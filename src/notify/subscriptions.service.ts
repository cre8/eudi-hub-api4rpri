import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Mailer } from '@nestjs/mail';
import { Interval } from '@nestjs/schedule';
import { randomBytes, randomUUID } from 'node:crypto';
import { ApiError } from '../common/api-error';
import { jcs } from '../common/util';
import { APP_CONFIG, AppConfig } from '../config';
import { SignerService } from '../crypto/signer.service';
import { EventLogService } from '../log/event-log.service';
import { AttestationFilter, matchesFilter } from './attestation-filter.dto';
import { AttestationRequestsService } from './attestation-requests.service';
import { mailProblem } from './mail-problem';
import { ConfirmationMail } from './mails';
import { webhookMessage } from './message';
import { CreateSubscription } from './subscription.dto';
import { Subscription, SubscriptionStore } from './subscription.store';
import { WebhookClient, WebhookError, urlProblem } from './webhook.client';

const HOUR = 3_600_000;

/** At most `max` uses of a key within a period. Kept in memory. */
class Limit {
  private readonly uses = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly period: number,
  ) {}

  /** The keys are addresses: they are not kept longer than they count. */
  forget(now = Date.now()): void {
    for (const [k, times] of this.uses) if (times[times.length - 1] <= now - this.period) this.uses.delete(k);
  }

  get size(): number {
    return this.uses.size;
  }

  take(key: string): boolean {
    this.forget();
    const from = Date.now() - this.period;
    const times = (this.uses.get(key) ?? []).filter((t) => t > from);
    if (times.length >= this.max) return false;
    this.uses.set(key, [...times, Date.now()]);
    return true;
  }
}

/** What a subscriber sees of a subscription. */
export function view(s: Subscription): Record<string, unknown> {
  return {
    id: s.id,
    channel: s.channel,
    filter: s.filter,
    state: s.state,
    created_at: s.createdAt,
    ...(s.confirmedAt ? { confirmed_at: s.confirmedAt } : {}),
    ...(s.lastDeliveryAt ? { last_delivery_at: s.lastDeliveryAt } : {}),
    ...(s.failure ? { failure: { since: s.failure.since, attempts: s.failure.attempts, next_at: s.failure.nextAt, reason: s.failure.reason } } : {}),
  };
}

/** Creating and confirming subscriptions. */
@Injectable()
export class SubscriptionsService {
  private readonly log = new Logger(SubscriptionsService.name);
  private readonly mailsPerAddress = new Limit(3, 24 * HOUR);
  private readonly callsPerHost = new Limit(20, HOUR);

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly events: EventLogService,
    private readonly requests: AttestationRequestsService,
    private readonly signer: SignerService,
    private readonly store: SubscriptionStore,
    private readonly webhooks: WebhookClient,
    @Optional() private readonly mailer?: Mailer,
  ) {}

  /** The privacy notice says when these are deleted. Returns how many keys are left. */
  @Interval(10 * 60_000)
  forgetOld(now = Date.now()): number {
    this.mailsPerAddress.forget(now);
    this.callsPerHost.forget(now);
    return this.mailsPerAddress.size + this.callsPerHost.size;
  }

  private create(channel: Subscription['channel'], target: string, filter: AttestationFilter, state: Subscription['state']): Subscription {
    const now = new Date().toISOString();
    return {
      id: randomUUID(),
      channel,
      target,
      filter: JSON.parse(JSON.stringify(filter)),
      state,
      createdAt: now,
      ...(state === 'active' ? { confirmedAt: now } : {}),
      cursor: this.events.head,
    };
  }

  private requestedBy(f: AttestationFilter): number {
    return new Set(this.requests.current().filter((r) => matchesFilter(r, f)).map((r) => r.wrpId)).size;
  }

  private checkSpace(): void {
    if (this.store.size >= this.cfg.notifications!.maxSubscriptions) throw new ApiError(503, 'No more subscriptions are accepted at the moment');
  }

  private checkFilter(f: AttestationFilter): void {
    if (f.identifier === undefined && f.credentialMeta === undefined) throw new ApiError(400, 'filter needs identifier or credentialMeta');
  }

  /** The endpoint has to return a random value, so nobody can subscribe the server of someone else. */
  async createWebhook(d: CreateSubscription): Promise<Record<string, unknown>> {
    this.checkFilter(d.filter);
    const url = d.url!;
    const problem = urlProblem(url);
    if (problem) throw new ApiError(400, problem);
    this.checkSpace();
    if (!this.callsPerHost.take(new URL(url).hostname)) throw new ApiError(429, 'Too many subscriptions for this host; try again later');

    const s = this.create('webhook', new URL(url).href, d.filter, 'active');
    const challenge = randomBytes(24).toString('base64url');
    const m = webhookMessage(this.cfg, this.signer, this.events, s, 'verification', { challenge, filter: s.filter });
    let answer: string;
    try {
      answer = (await this.webhooks.post(s.target, m.body, m.headers)).trim();
    } catch (err) {
      throw new ApiError(422, `Not subscribed: ${err instanceof WebhookError ? err.message : 'the endpoint could not be reached'}`);
    }
    if (answer !== challenge) {
      try {
        if (JSON.parse(answer)?.challenge !== challenge) throw new Error();
      } catch {
        throw new ApiError(422, 'Not subscribed: the endpoint did not return the challenge');
      }
    }
    this.checkSpace();
    this.store.add(s);
    return { ...view(s), token: this.store.token(s.id, 'manage'), wrp_count: this.requestedBy(s.filter) };
  }

  /** The answer never says whether the address is known. */
  createEmail(d: CreateSubscription): Record<string, unknown> {
    this.checkFilter(d.filter);
    if (!this.mailer) throw new ApiError(400, 'E-mail is not offered');
    this.checkSpace();
    const answer = { state: 'confirmation_sent', filter: d.filter, wrp_count: this.requestedBy(d.filter) };
    const address = d.email!;
    const same = this.store.all().find((s) => s.channel === 'email' && s.target === address && s.state !== 'paused' && jcs(s.filter) === jcs(JSON.parse(JSON.stringify(d.filter))));
    if (same?.state === 'active' || !this.mailsPerAddress.take(address.toLowerCase())) return answer;
    const s = same ?? this.create('email', address, d.filter, 'pending');
    if (!same) this.store.add(s);
    // Not awaited: the time taken would tell that a mail is sent.
    this.mailer
      .send(ConfirmationMail, { to: { address }, data: { subscription: s, known: this.isKnown(s.filter), requestedBy: answer.wrp_count } })
      .catch((err: unknown) => this.log.warn(`Confirmation mail for subscription ${s.id} not sent (${mailProblem(err)})`));
    return answer;
  }

  private isKnown(f: AttestationFilter): boolean {
    const now = this.requests.current();
    return (
      (f.identifier === undefined || now.some((r) => r.identifiers.includes(f.identifier!))) &&
      (f.credentialMeta ?? []).every((t) => now.some((r) => r.type === t)) &&
      (f.credentialFormat === undefined || now.some((r) => r.format === f.credentialFormat))
    );
  }

  /** From now on; what happened between subscribing and confirming is not sent. */
  confirm(s: Subscription): Record<string, unknown> {
    if (s.state === 'pending') {
      s.state = 'active';
      s.confirmedAt = new Date().toISOString();
      s.cursor = this.events.head;
      this.store.save();
    }
    return view(s);
  }
}

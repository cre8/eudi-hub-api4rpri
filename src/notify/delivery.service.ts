import { BeforeApplicationShutdown, Inject, Injectable, Logger, OnApplicationBootstrap, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Mailer } from '@nestjs/mail';
import { Interval } from '@nestjs/schedule';
import { APP_CONFIG, AppConfig } from '../config';
import { SignerService } from '../crypto/signer.service';
import { EventLogService, LOG_APPENDED } from '../log/event-log.service';
import { matchesFilter } from './attestation-filter.dto';
import { AttestationRequest, AttestationRequestsService } from './attestation-requests.service';
import { NotificationMail } from './mails';
import { matchJson, webhookMessage } from './message';
import { Subscription, SubscriptionStore } from './subscription.store';
import { WebhookClient, WebhookError } from './webhook.client';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Waiting time after the n-th failure in a row; the last one repeats. */
const RETRY_AFTER = [1, 5, 30, 120, 360, 720].map((m) => m * MINUTE);
const PAUSE_AFTER = 7 * DAY;
const DELETE_PAUSED_AFTER = 30 * DAY;
export const PENDING_FOR = 2 * DAY;
const MAIL_TIMEOUT = 2 * MINUTE;
const PARALLEL = 5;

/**
 * Sends what subscriptions wait for. Each subscription knows the sequence
 * number everything is delivered up to, so there is no queue: a delivery that
 * failed or was cut off by a restart is simply still due. The position is
 * saved after the delivery, so a message can be sent twice, but never not at all.
 */
@Injectable()
export class DeliveryService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly log = new Logger(DeliveryService.name);
  private running?: Promise<void>;
  private again = false;
  private stopping = false;

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly events: EventLogService,
    private readonly requests: AttestationRequestsService,
    private readonly signer: SignerService,
    private readonly store: SubscriptionStore,
    private readonly webhooks: WebhookClient,
    @Optional() private readonly mailer?: Mailer,
  ) {}

  onApplicationBootstrap(): void {
    this.store.checkCursors();
    void this.run();
  }

  /** Waits for the deliveries on their way, so that they are not sent again after the restart. */
  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    await this.running;
  }

  /** Delivers everything that is due. The sync does not wait for it. */
  @OnEvent(LOG_APPENDED)
  @Interval(MINUTE)
  run(): Promise<void> {
    this.again = true;
    this.running ??= this.loop().finally(() => (this.running = undefined));
    return this.running;
  }

  private async loop(): Promise<void> {
    while (this.again && !this.stopping) {
      this.again = false;
      try {
        await this.deliverDue();
      } catch (err) {
        this.log.error(err instanceof Error ? err.stack : String(err));
      }
    }
  }

  private async deliverDue(): Promise<void> {
    const head = this.events.head;
    const all = this.requests.all();
    const due: Array<{ s: Subscription; matches: AttestationRequest[] }> = [];
    for (const s of this.store.all()) {
      if (s.state !== 'active' || s.cursor >= head) continue;
      const matches = all.filter((r) => Number(r.sequenceNumber) > s.cursor && matchesFilter(r, s.filter));
      // Not saved on its own: after a restart the same events are looked at again, without a match.
      if (!matches.length) s.cursor = head;
      else if (!s.failure || Date.parse(s.failure.nextAt) <= Date.now()) due.push({ s, matches });
    }
    const work = due.values();
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (const { s, matches } of work) {
          if (this.stopping) return;
          await this.deliver(s, matches, head);
        }
      }),
    );
  }

  private async deliver(s: Subscription, matches: AttestationRequest[], head: number): Promise<void> {
    if (!this.store.get(s.id)) return; // unsubscribed meanwhile
    try {
      if (s.channel === 'webhook') await this.sendWebhook(s, matches);
      else await this.sendMail(s, matches);
      s.cursor = head;
      s.lastDeliveryAt = new Date().toISOString();
      delete s.failure;
      this.log.log(`Subscription ${s.id}: ${matches.length} requests delivered by ${s.channel}`);
    } catch (err) {
      this.failed(s, err);
    }
    this.store.save();
  }

  private failed(s: Subscription, err: unknown): void {
    const now = Date.now();
    const attempts = (s.failure?.attempts ?? 0) + 1;
    const since = s.failure?.since ?? new Date(now).toISOString();
    const wait = RETRY_AFTER[Math.min(attempts, RETRY_AFTER.length) - 1];
    s.failure = { since, attempts, nextAt: new Date(now + wait).toISOString(), reason: err instanceof WebhookError ? err.message : 'the message could not be sent' };
    if (now - Date.parse(since) >= PAUSE_AFTER) s.state = 'paused';
    // Without the message of other errors: it can hold the address.
    const e = err as { name?: string; code?: unknown };
    this.log.warn(
      `Subscription ${s.id}: delivery ${attempts} by ${s.channel} failed (${err instanceof WebhookError ? err.message : `${e?.name ?? 'Error'} ${e?.code ?? ''}`.trim()})` +
        (s.state === 'paused' ? '; paused' : `; next in ${wait / MINUTE} min`),
    );
  }

  private async sendWebhook(s: Subscription, matches: AttestationRequest[]): Promise<void> {
    const m = webhookMessage(this.cfg, this.signer, this.events, s, 'attestation_requested', { matches: matches.map((r) => matchJson(this.cfg, r)) });
    await this.webhooks.post(s.target, m.body, m.headers);
  }

  private async sendMail(s: Subscription, matches: AttestationRequest[]): Promise<void> {
    if (!this.mailer) throw new Error('E-mail is not configured');
    await this.mailer.send(NotificationMail, {
      to: { address: s.target },
      data: { subscription: s, requests: matches },
      // The same mail sent twice has the same Message-ID.
      idempotencyKey: `${s.id}-${matches[0].id}-${matches[matches.length - 1].id}`,
      retry: false, // retried here, also after a restart
      signal: AbortSignal.timeout(MAIL_TIMEOUT),
    });
  }

  /** Deletes what was never confirmed, and what has been paused for long. */
  @Interval(10 * MINUTE)
  cleanUp(now = Date.now()): void {
    for (const s of this.store.all()) {
      const unconfirmed = s.state === 'pending' && now - Date.parse(s.createdAt) >= PENDING_FOR;
      const abandoned = s.state === 'paused' && now - Date.parse(s.failure!.since) >= PAUSE_AFTER + DELETE_PAUSED_AFTER;
      if (unconfirmed || abandoned) this.store.remove(s.id);
    }
  }
}

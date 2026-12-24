import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { writeFileAtomic } from '../common/durable';
import { NotificationsConfig } from '../config';
import { EventLogService } from '../log/event-log.service';
import { AttestationFilter } from './attestation-filter.dto';

export const NOTIFICATIONS_CONFIG = Symbol('NOTIFICATIONS_CONFIG');

export interface Subscription {
  id: string;
  channel: 'webhook' | 'email';
  /** URL or e-mail address. */
  target: string;
  filter: AttestationFilter;
  state: 'pending' | 'active' | 'paused';
  createdAt: string;
  confirmedAt?: string;
  /** Everything up to this sequence number is delivered. */
  cursor: number;
  lastDeliveryAt?: string;
  failure?: { since: string; attempts: number; nextAt: string; reason: string };
}

/** What a token allows. Each kind works for its own purpose only. */
export type TokenPurpose = 'confirm' | 'manage' | 'unsubscribe';

interface StoreFile {
  log_id: string;
  log_epoch: number;
  subscriptions: Subscription[];
}

/**
 * The subscriptions, in one file that is replaced atomically. It holds
 * personal data and is therefore not in DATA_DIR, which is backed up for a year.
 * Tokens are not stored: they are derived from the subscription and a secret.
 */
@Injectable()
export class SubscriptionStore {
  private readonly log = new Logger(SubscriptionStore.name);
  private readonly subs = new Map<string, Subscription>();
  private readonly file: string;
  private readonly secret: Buffer;
  private readonly stored?: StoreFile;

  constructor(
    @Inject(NOTIFICATIONS_CONFIG) cfg: NotificationsConfig,
    private readonly events: EventLogService,
  ) {
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    this.file = path.join(cfg.dataDir, 'subscriptions.json');
    const secretFile = path.join(cfg.dataDir, 'token.key');
    if (!fs.existsSync(secretFile)) writeFileAtomic(secretFile, randomBytes(32), 0o600);
    this.secret = fs.readFileSync(secretFile);
    if (fs.existsSync(this.file)) this.stored = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    for (const s of this.stored?.subscriptions ?? []) this.subs.set(s.id, s);
  }

  /** Called once the event log is read. Sequence numbers of another log mean nothing here: go on from its head. */
  checkCursors(): void {
    const { log_id, log_epoch } = this.events.id;
    const same = this.stored?.log_id === log_id && this.stored.log_epoch === log_epoch;
    let moved = 0;
    for (const s of this.subs.values()) {
      if (same && s.cursor <= this.events.head) continue;
      s.cursor = this.events.head;
      moved++;
    }
    if (moved) {
      this.log.warn(`The event log is not the one ${moved} subscriptions were at; they go on from its head`);
      this.save();
    }
  }

  all(): Subscription[] {
    return [...this.subs.values()];
  }

  get(id: string): Subscription | undefined {
    return this.subs.get(id);
  }

  get size(): number {
    return this.subs.size;
  }

  add(s: Subscription): void {
    this.subs.set(s.id, s);
    this.save();
  }

  remove(id: string): void {
    if (this.subs.delete(id)) this.save();
  }

  save(): void {
    const data: StoreFile = { ...this.events.id, subscriptions: this.all() };
    writeFileAtomic(this.file, JSON.stringify(data, null, 2), 0o600);
  }

  counts(): Record<string, number> {
    const n = { active: 0, pending: 0, paused: 0, failing: 0 };
    for (const s of this.subs.values()) {
      n[s.state]++;
      if (s.state === 'active' && s.failure) n.failing++;
    }
    return n;
  }

  token(id: string, purpose: TokenPurpose): string {
    return createHmac('sha256', this.secret).update(`${purpose}:${id}`).digest('base64url');
  }

  /** The subscription, if the token allows the purpose for it. */
  authorised(id: string, purpose: TokenPurpose, token: string | undefined): Subscription | undefined {
    const want = Buffer.from(this.token(id, purpose));
    const got = Buffer.from(token ?? '');
    return got.length === want.length && timingSafeEqual(got, want) ? this.subs.get(id) : undefined;
  }
}

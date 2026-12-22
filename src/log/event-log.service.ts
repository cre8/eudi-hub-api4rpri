import { Inject, Injectable, Logger } from '@nestjs/common';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../config';
import { LogEvent } from '../common/types';
import { jcs } from '../common/util';
import { MerkleTree, leafHash } from './merkle';

interface LogIdentity {
  log_id: string;
  log_epoch: number;
}

export type NewEvent = Omit<LogEvent, 'event_id' | 'sequence_number' | 'published_at'>;

/**
 * Append-only event log (clause 5.6), persisted as JSON Lines. Events are
 * never changed or removed (PRO-5.6.3-03); sequence numbers start at 1 and
 * have no gaps (API-5.6.3-01).
 */
@Injectable()
export class EventLogService {
  private readonly log = new Logger(EventLogService.name);
  private events: LogEvent[] = [];
  private byId = new Map<string, LogEvent>();
  private tree = new MerkleTree([]);
  private identity!: LogIdentity;
  private file!: string;
  /** Listeners notified after each append batch. */
  private listeners: Array<() => void> = [];

  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  init(): void {
    fs.mkdirSync(this.cfg.dataDir, { recursive: true });
    const idFile = path.join(this.cfg.dataDir, 'log.json');
    if (fs.existsSync(idFile)) {
      this.identity = JSON.parse(fs.readFileSync(idFile, 'utf8'));
    } else {
      this.identity = { log_id: randomUUID(), log_epoch: 1 };
      fs.writeFileSync(idFile, JSON.stringify(this.identity, null, 2));
    }
    this.file = path.join(this.cfg.dataDir, 'events.jsonl');
    if (fs.existsSync(this.file)) {
      const lines = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean);
      for (const line of lines) this.index(JSON.parse(line));
    }
    this.log.log(`Event log ${this.identity.log_id} epoch ${this.identity.log_epoch}: ${this.events.length} events`);
  }

  private index(e: LogEvent): void {
    if (Number(e.sequence_number) !== this.events.length + 1) {
      throw new Error(`Event log corrupt: expected sequence ${this.events.length + 1}, got ${e.sequence_number}`);
    }
    this.events.push(e);
    this.byId.set(e.event_id, e);
    this.tree.push(leafHash(Buffer.from(jcs(e), 'utf8')));
  }

  /** Appends events in the given order, all with the same publication time. */
  append(batch: NewEvent[]): LogEvent[] {
    if (batch.length === 0) return [];
    const published_at = new Date().toISOString();
    const out: LogEvent[] = [];
    for (const n of batch) {
      const { event_type, wrp_id, ...rest } = n;
      const e: LogEvent = {
        event_id: randomUUID(),
        sequence_number: String(this.events.length + 1),
        event_type,
        published_at,
        wrp_id,
        ...rest,
      };
      // Write before indexing: an event becomes visible only once it is durable.
      fs.appendFileSync(this.file, JSON.stringify(e) + '\n');
      this.index(e);
      out.push(e);
    }
    for (const l of this.listeners) l();
    return out;
  }

  onAppend(l: () => void): void {
    this.listeners.push(l);
  }

  get head(): number {
    return this.events.length;
  }

  get id(): LogIdentity {
    return this.identity;
  }

  /** Events with sequence numbers 1..n. */
  upTo(n: number): LogEvent[] {
    return this.events.slice(0, n);
  }

  bySequence(seq: number): LogEvent | undefined {
    return this.events[seq - 1];
  }

  byEventId(id: string): LogEvent | undefined {
    return this.byId.get(id);
  }

  merkle(): MerkleTree {
    return this.tree;
  }
}

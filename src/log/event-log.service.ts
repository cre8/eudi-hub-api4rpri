import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../config';
import { LogEvent } from '../common/types';
import { jcs } from '../common/util';
import { fsyncDir, writeFileAtomic } from '../common/durable';
import { MerkleTree, leafHash } from './merkle';

interface LogIdentity {
  log_id: string;
  log_epoch: number;
}

/** Emitted after each batch, once its events are visible. */
export const LOG_APPENDED = 'log.appended';

export type NewEvent = Omit<LogEvent, 'event_id' | 'sequence_number' | 'published_at'>;

/** Committed state of events.jsonl: its length in bytes and the number of events in it. */
interface Commit {
  length: number;
  head: number;
}

/**
 * Append-only event log (clause 5.6), persisted as JSON Lines. Events are
 * never changed or removed (PRO-5.6.3-03); sequence numbers start at 1 and
 * have no gaps (API-5.6.3-01).
 *
 * Crash safety: a batch is written in one write and flushed, then
 * events.commit.json (replaced atomically) records the new length. Only
 * then do the events become visible. At startup everything after the
 * committed length is discarded: a batch is either complete or absent,
 * and a cut-off line can never stop the service from starting. Discarded
 * events were never served; the next sync derives them again.
 */
@Injectable()
export class EventLogService {
  private readonly log = new Logger(EventLogService.name);
  private events: LogEvent[] = [];
  private byId = new Map<string, LogEvent>();
  private tree = new MerkleTree([]);
  private identity!: LogIdentity;
  private file!: string;
  private commitFile!: string;
  private commit: Commit = { length: 0, head: 0 };

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Optional() private readonly emitter?: EventEmitter2,
  ) {}

  init(): void {
    fs.mkdirSync(this.cfg.dataDir, { recursive: true });
    const idFile = path.join(this.cfg.dataDir, 'log.json');
    if (fs.existsSync(idFile)) {
      this.identity = JSON.parse(fs.readFileSync(idFile, 'utf8'));
    } else {
      this.identity = { log_id: randomUUID(), log_epoch: 1 };
      writeFileAtomic(idFile, JSON.stringify(this.identity, null, 2));
    }
    this.file = path.join(this.cfg.dataDir, 'events.jsonl');
    this.commitFile = path.join(this.cfg.dataDir, 'events.commit.json');
    if (!fs.existsSync(this.file)) {
      fs.closeSync(fs.openSync(this.file, 'a'));
      fsyncDir(this.cfg.dataDir);
    }
    const buf = fs.readFileSync(this.file);
    let length: number;
    if (fs.existsSync(this.commitFile)) {
      this.commit = JSON.parse(fs.readFileSync(this.commitFile, 'utf8'));
      length = this.commit.length;
      if (buf.length < length) {
        throw new Error(`Event log corrupt: ${this.file} has ${buf.length} bytes, ${length} are committed`);
      }
    } else {
      // Log written before commit files existed: keep every complete line.
      length = buf.lastIndexOf(0x0a) + 1;
    }
    for (const line of buf.subarray(0, length).toString('utf8').split('\n')) {
      if (line) this.index(JSON.parse(line));
    }
    if (fs.existsSync(this.commitFile) && this.events.length !== this.commit.head) {
      throw new Error(`Event log corrupt: ${this.events.length} events in the committed part, commit says ${this.commit.head}`);
    }
    if (buf.length > length) {
      this.log.warn(`Discarding ${buf.length - length} uncommitted bytes after event ${this.events.length} (interrupted write)`);
      fs.truncateSync(this.file, length);
    }
    if (!fs.existsSync(this.commitFile) || buf.length > length) this.writeCommit({ length, head: this.events.length });
    this.log.log(`Event log ${this.identity.log_id} epoch ${this.identity.log_epoch}: ${this.events.length} events`);
  }

  private writeCommit(c: Commit): void {
    writeFileAtomic(this.commitFile, JSON.stringify(c));
    this.commit = c;
  }

  private index(e: LogEvent): void {
    if (Number(e.sequence_number) !== this.events.length + 1) {
      throw new Error(`Event log corrupt: expected sequence ${this.events.length + 1}, got ${e.sequence_number}`);
    }
    this.events.push(e);
    this.byId.set(e.event_id, e);
    this.tree.push(leafHash(Buffer.from(jcs(e), 'utf8')));
  }

  /**
   * Appends events in the given order, all with the same publication time, as one
   * all-or-nothing batch. Throws if the batch cannot be made durable; the log then
   * stays as it was.
   */
  append(batch: NewEvent[]): LogEvent[] {
    if (batch.length === 0) return [];
    const published_at = new Date().toISOString();
    const out: LogEvent[] = batch.map((n, i) => {
      const { event_type, wrp_id, ...rest } = n;
      return {
        event_id: randomUUID(),
        sequence_number: String(this.events.length + 1 + i),
        event_type,
        published_at,
        wrp_id,
        ...rest,
      };
    });
    const data = Buffer.from(out.map((e) => JSON.stringify(e) + '\n').join(''), 'utf8');
    const fd = fs.openSync(this.file, 'r+');
    try {
      // Drop leftovers of an earlier failed append, then write the batch after the committed part.
      fs.ftruncateSync(fd, this.commit.length);
      let off = 0;
      while (off < data.length) off += fs.writeSync(fd, data, off, data.length - off, this.commit.length + off);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    this.writeCommit({ length: this.commit.length + data.length, head: this.events.length + out.length });
    // Index only after the commit: an event becomes visible once it is durable.
    for (const e of out) this.index(e);
    this.emitter?.emit(LOG_APPENDED);
    return out;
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

import { Injectable } from '@nestjs/common';
import { ApiError, RedirectSignal } from '../common/api-error';
import { Snapshot } from '../common/types';
import { b64urlJson, isoMs, sha256Hex } from '../common/util';
import { EventLogService } from '../log/event-log.service';
import { RULES_VERSION, RegisterState, deriveRegister, validityBoundaries } from './derive';
import { Query } from '../api/query';
import { SourceTrustService } from '../hub/source-trust.service';

const MIN_T = Date.parse('1970-01-01T00:00:00Z');
const MAX_T = Date.parse('9999-12-31T23:59:59.999Z');
const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;

export interface Cursor {
  v: 1;
  ep: number;
  s: number;
  e: string;
  f: string;
  k: string[];
}

export interface ResolvedState {
  state: RegisterState;
  snapshot: Snapshot;
  /** The request names a fixed register state (clause 5.3). */
  fixed: boolean;
  cursor?: Cursor;
  /** Seconds until the latest register state can change without an event. */
  maxAge?: number;
}

/** Register states (clause 5.3), derived from the event log and cached. */
@Injectable()
export class RegisterService {
  private cache = new Map<string, RegisterState>();
  private boundaryCache?: { n: number; b: number[] };

  constructor(
    private readonly log: EventLogService,
    private readonly trust: SourceTrustService,
  ) {}

  private boundaries(n: number): number[] {
    if (this.boundaryCache?.n !== n) this.boundaryCache = { n, b: validityBoundaries(this.log.upTo(n)) };
    return this.boundaryCache.b;
  }

  /**
   * Canonical time of the interval of evaluation instants that give the same
   * register state as t: the latest validity boundary, or the publication
   * time of event `n`, that is not later than t.
   */
  canonicalTime(n: number, t: number): number {
    const pub = n > 0 ? Date.parse(this.log.bySequence(n)!.published_at) : MIN_T;
    let c = pub <= t ? pub : MIN_T;
    for (const b of this.boundaries(n)) {
      if (b > t) break;
      if (b > c) c = b;
    }
    return c;
  }

  /** Next instant after t at which the state of events 1..n changes without an event. */
  nextChange(n: number, t: number): number | undefined {
    return this.boundaries(n).find((b) => b > t);
  }

  get(n: number, evaluatedAt: string): RegisterState {
    const key = `${n}|${evaluatedAt}|${this.trust.version}`;
    let s = this.cache.get(key);
    if (!s) {
      s = deriveRegister(this.log.upTo(n), evaluatedAt, (c, wrpId) => this.trust.verify(c, wrpId));
      if (this.cache.size >= 64) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, s);
    } else {
      this.cache.delete(key);
      this.cache.set(key, s); // LRU
    }
    return s;
  }

  snapshotOf(n: number, evaluatedAt: string): Snapshot {
    return {
      log_id: this.log.id.log_id,
      log_epoch: this.log.id.log_epoch,
      as_of_sequence: String(n),
      evaluated_at: evaluatedAt,
      rules_version: RULES_VERSION,
    };
  }

  /** Latest register state served, evaluated now. */
  latest(): { n: number; evaluatedAt: string } {
    const n = this.log.head;
    return { n, evaluatedAt: isoMs(this.canonicalTime(n, Date.now())) };
  }

  /**
   * Selects the register state of a request (API-5.3-03 to API-5.3-11).
   * `filterKey` identifies the filter parameters a cursor is bound to.
   */
  resolve(q: Query, filterKey: string): ResolvedState {
    const head = this.log.head;
    const cursorRaw = q.str('cursor');
    const asOfRaw = q.str('as_of_sequence');
    const evalRaw = q.str('evaluated_at');

    let cursor: Cursor | undefined;
    if (cursorRaw !== undefined) {
      cursor = this.decodeCursor(cursorRaw);
      if (cursor.ep !== this.log.id.log_epoch) throw new ApiError(410, 'The cursor belongs to an earlier epoch of the event log');
      if (cursor.f !== this.filterHash(filterKey)) throw new ApiError(400, 'The cursor was issued for other filter parameters');
      if (asOfRaw !== undefined && asOfRaw !== String(cursor.s)) throw new ApiError(400, 'as_of_sequence names another register state than the cursor');
      if (evalRaw !== undefined && evalRaw !== cursor.e) throw new ApiError(400, 'evaluated_at names another register state than the cursor');
      if (cursor.s > head) throw new ApiError(400, 'Invalid cursor');
      return this.build(cursor.s, cursor.e, true, head, cursor);
    }

    let n = head;
    if (asOfRaw !== undefined) {
      if (!/^[0-9]+$/.test(asOfRaw)) throw new ApiError(400, 'as_of_sequence must be a string of decimal digits');
      const v = BigInt(asOfRaw);
      if (v > BigInt(head)) {
        throw new ApiError(409, `as_of_sequence ${asOfRaw} is beyond the latest register state served`, { latest_as_of_sequence: String(head) });
      }
      n = Number(v);
    }

    if (evalRaw !== undefined) {
      if (!RFC3339.test(evalRaw)) throw new ApiError(400, 'evaluated_at must be an RFC 3339 date-time');
      const t = Date.parse(evalRaw);
      if (Number.isNaN(t) || t < MIN_T || t > MAX_T) throw new ApiError(400, 'evaluated_at is out of range');
      const canonical = isoMs(this.canonicalTime(n, t));
      if (canonical !== evalRaw) {
        // API-5.3-11
        const params = q.withReplaced({ evaluated_at: canonical, as_of_sequence: String(n) });
        throw new RedirectSignal(asOfRaw !== undefined ? 308 : 307, `${q.path}?${params}`);
      }
      return this.build(n, canonical, asOfRaw !== undefined || n < head, head);
    }

    // API-5.3-09: without evaluated_at
    const t = n < head ? Date.parse(this.log.bySequence(n)?.published_at ?? new Date(MIN_T).toISOString()) : Date.now();
    return this.build(n, isoMs(this.canonicalTime(n, t)), n < head, head);
  }

  private build(n: number, evaluatedAt: string, fixed: boolean, head: number, cursor?: Cursor): ResolvedState {
    let maxAge: number | undefined;
    if (!fixed && n === head) {
      const next = this.nextChange(n, Date.now());
      if (next !== undefined) maxAge = Math.max(0, Math.floor((next - Date.now()) / 1000));
    }
    return { state: this.get(n, evaluatedAt), snapshot: this.snapshotOf(n, evaluatedAt), fixed, cursor, maxAge };
  }

  filterHash(filterKey: string): string {
    return sha256Hex(filterKey).slice(0, 16);
  }

  encodeCursor(r: ResolvedState, filterKey: string, k: string[]): string {
    const c: Cursor = { v: 1, ep: this.log.id.log_epoch, s: Number(r.snapshot.as_of_sequence), e: r.snapshot.evaluated_at, f: this.filterHash(filterKey), k };
    return b64urlJson(c);
  }

  private decodeCursor(raw: string): Cursor {
    try {
      const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor;
      if (c.v !== 1 || !Array.isArray(c.k) || typeof c.s !== 'number' || typeof c.e !== 'string') throw new Error();
      return c;
    } catch {
      throw new ApiError(400, 'Invalid cursor');
    }
  }
}

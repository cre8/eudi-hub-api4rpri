import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import * as fs from 'node:fs';
import { gzipSync } from 'node:zlib';
import { ApiError } from '../common/api-error';
import { isoMs, sha256Hex } from '../common/util';
import { APP_CONFIG, AppConfig } from '../config';
import { EventLogService, LOG_APPENDED } from '../log/event-log.service';
import { deriveRegister } from '../register/derive';
import { RegisterService } from '../register/register.service';
import { SyncService } from '../sync/sync.service';
import { certificatesOf, registeredParties } from './adapter';
import { Analytics } from './analytics';
import { basicEvents, changes, quality } from './changes';
import type { Answer, EventKind, Meta, PartyRef, ServiceLinks } from './contract';
import { RegisterHistory } from './history';
import { qualityIssues } from './quality';
import { RegisterSearch, SearchIndex } from './search';
import { combinations, credentials, ecosystem, familyOr, fields, overview, vocabulary } from './stats';
import type { Certificate, QualityIssue, RegisterEvent } from './types';

/** Raised with a change of contract.ts that breaks a reader. */
export const API_VERSION = 1;
/** Raised with an addition to contract.ts. */
export const API_REVISION = 2;
/** Raised when the same register gives other answers: groupings, names, categories, ways of counting. */
export const ANALYSIS_RULES_VERSION = 2;

export const QUALITY_FINDINGS = 100;
export const CHANGES_EVENTS = 300;

/** Serialised answers kept for the current state. */
const CACHED_ANSWERS = 200;
/** Smaller answers are not worth compressing. */
const GZIP_FROM = 1024;

/** An answer as it is sent. */
export interface Body {
  bytes: Buffer;
  hash: string;
  gzip?: Buffer;
}

export function gzipOf(b: Body): Buffer | undefined {
  if (b.bytes.length < GZIP_FROM) return undefined;
  return (b.gzip ??= gzipSync(b.bytes));
}

/** Changes of the register seen before the event log began (assets/earlier-changes.json). */
interface EarlierChanges {
  /** Where they come from, for people. */
  source: string;
  /** Time of the first register state that was seen. */
  since: string;
  /** Register states seen before the one the log begins with. */
  states: number;
  /** Newest first. */
  events: { at: string; kind: EventKind; party: PartyRef; detail: string }[];
}

/** What depends on the log alone and is costly to compute. */
interface Model {
  key: string;
  analytics: Analytics;
  issues: QualityIssue[];
  index: SearchIndex;
  /** By wrpId, also of cancelled WRPs. */
  certificates: Map<string, Certificate[]>;
}

/** One register state, ready to answer from. */
export interface AnalysisState {
  model: Model;
  meta: Meta;
  links: ServiceLinks;
  syncedAt: string;
  a: Analytics;
  issues: QualityIssue[];
  /** Newest first. */
  events: RegisterEvent[];
  search: RegisterSearch;
}

/** The resources without parameters, also computed ahead after every change of the log. */
const FIXED = {
  vocabulary: (s: AnalysisState) => vocabulary(s.a, s.links),
  overview: (s: AnalysisState) => overview(s.a, basicEvents(s.events), s.syncedAt),
  overviewExtended: (s: AnalysisState) => overview(s.a, s.events, s.syncedAt),
  credentials: (s: AnalysisState) => credentials(s.a),
  ecosystem: (s: AnalysisState) => ecosystem(s.a, s.syncedAt),
  searchOptions: (s: AnalysisState) => s.search.options(),
  changes: (s: AnalysisState) => changes(s.events, {}, { offset: 0, limit: CHANGES_EVENTS }, (id) => !!s.a.rp(id)),
  changesExtended: (s: AnalysisState) => changes(s.events, { extended: true }, { offset: 0, limit: CHANGES_EVENTS }, (id) => !!s.a.rp(id)),
  quality: (s: AnalysisState) => quality(s.issues, { offset: 0, limit: QUALITY_FINDINGS }),
};

/** The resources that differ only by credential family. */
const BY_FAMILY = {
  fields: (s: AnalysisState, family: string) => fields(s.a, family),
  combinations: (s: AnalysisState, family: string) => combinations(s.a, family),
};

/**
 * The analysis of the latest register state: what the register says in aggregate, with the
 * groupings and rules of this service. Computed once per state and kept, with the answers
 * that are asked for again and again.
 */
@Injectable()
export class AnalysisService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AnalysisService.name);
  private readonly history = new RegisterHistory();
  private readonly earlier?: EarlierChanges;
  private readonly links: ServiceLinks;
  private model?: Model;
  private state?: AnalysisState;
  /** Serialised answers for `state`, least recently used first. */
  private answers = new Map<string, Body>();

  constructor(
    @Inject(APP_CONFIG) cfg: AppConfig,
    private readonly log: EventLogService,
    private readonly reg: RegisterService,
    private readonly sync: SyncService,
  ) {
    if (cfg.earlierChangesPath) this.earlier = JSON.parse(fs.readFileSync(cfg.earlierChangesPath, 'utf8')) as EarlierChanges;
    const b = cfg.publicBaseUrl;
    this.links = {
      requestsFeed: `${b}/x/attestation-requests.atom`,
      subscribe: cfg.notifications ? `${b}/ui#/subscribe` : null,
      searchCsv: `${b}/x/search.csv`,
    };
  }

  onApplicationBootstrap(): void {
    this.warm();
  }

  @OnEvent(LOG_APPENDED)
  onAppended(): void {
    this.warm();
  }

  /**
   * Computes the state and the answers everybody asks for ahead of the first request. In steps
   * after the current work, so that neither the sync nor other requests wait for all of it.
   */
  private warm(): void {
    if (this.log.head === 0) return;
    const steps = [
      () => this.current(),
      () => this.current().model.index.warm(),
      ...Object.keys(FIXED).map((name) => () => gzipOf(this.fixed(name as keyof typeof FIXED))),
      ...Object.keys(BY_FAMILY).map((name) => () => gzipOf(this.byFamily(name as keyof typeof BY_FAMILY, undefined))),
    ];
    const next = () => {
      try {
        steps.shift()!();
      } catch (err) {
        this.logger.error(`Analysis failed: ${err instanceof Error ? err.stack : String(err)}`);
        return;
      }
      if (steps.length) setImmediate(next);
    };
    setImmediate(next);
  }

  /** The latest register state. Only what has changed since the last call is computed. */
  current(): AnalysisState {
    const n = this.log.head;
    // An empty register would be a wrong answer, and readers would keep it in place of their last good one.
    if (n === 0) throw new ApiError(503, 'The register has not been read yet');
    // Everything relative ("valid", "in effect", "last 7 days") counts from the hub's own time, not from the clock.
    const hub = Date.parse(this.sync.status().hubSyncedAt ?? '');
    const syncedAt = Number.isNaN(hub) ? this.log.bySequence(n)!.published_at : new Date(hub).toISOString();
    const evaluatedAt = isoMs(this.reg.canonicalTime(n, Date.parse(syncedAt)));
    const key = `${n}|${evaluatedAt}`;
    if (this.model?.key !== key) {
      // Not from the register service: its cache would keep a state per sync, and the checks of
      // the signatures, which nothing here reads, take most of the time.
      const { wrps } = deriveRegister(this.log.upTo(n), evaluatedAt);
      const parties = registeredParties(wrps);
      const analytics = new Analytics(parties);
      this.model = {
        key,
        analytics,
        issues: qualityIssues(parties.rps),
        index: new SearchIndex(analytics),
        certificates: new Map(wrps.map((w) => [w.wrpId, certificatesOf(w)])),
      };
    }
    if (this.state?.model !== this.model || this.state.syncedAt !== syncedAt) {
      this.state = this.stateOf(this.model, n, syncedAt);
      this.answers = new Map();
    }
    return this.state;
  }

  /** Times of the batches that only restate records after a change of the mapping: no register states of their own. */
  private restated(): string[] {
    return (this.sync.status().remaps ?? []).flatMap((r) => (r.restates && this.log.bySequence(r.from)?.published_at) || []);
  }

  private stateOf(model: Model, n: number, syncedAt: string): AnalysisState {
    this.history.read(this.log.upTo(n).slice(this.history.length), (sequence) => this.sync.isRemap(sequence));
    const { earlier, links } = this;
    const events = this.history.events(
      (wrpId) => model.certificates.get(wrpId) ?? [],
      syncedAt,
      earlier?.events.map((e) => ({ at: e.at, kind: e.kind, source: 'snapshot', rpId: e.party.id, rpName: e.party.name, detail: e.detail })),
    );
    const meta: Meta = {
      apiVersion: API_VERSION,
      apiRevision: API_REVISION,
      state: sha256Hex(JSON.stringify([API_VERSION, API_REVISION, ANALYSIS_RULES_VERSION, this.log.id, model.key, syncedAt, earlier, links])).slice(0, 16),
      hubSyncedAt: syncedAt,
      historySince: earlier?.since ?? this.log.bySequence(1)!.published_at,
      recordedStates: this.history.recordedStates(this.restated()) + (earlier?.states ?? 0),
      rulesVersion: ANALYSIS_RULES_VERSION,
    };
    const a = model.analytics;
    return { model, meta, links, syncedAt, a, issues: model.issues, events, search: new RegisterSearch(model.index, events, model.issues) };
  }

  /** The answer with the data `compute` gives; undefined when it gives none. Kept under `key` if there is one. */
  answer(key: string | undefined, compute: (s: AnalysisState) => unknown): Body | undefined {
    return this.body(key, (s) => {
      const data = compute(s);
      return data === undefined ? undefined : JSON.stringify({ meta: s.meta, data } satisfies Answer<unknown>);
    });
  }

  /** The same for an answer that is a text as it is. */
  body(key: string | undefined, compute: (s: AnalysisState) => string | undefined): Body | undefined {
    const s = this.current();
    const known = key === undefined ? undefined : this.answers.get(key);
    if (known) {
      this.answers.delete(key!);
      this.answers.set(key!, known); // LRU
      return known;
    }
    const text = compute(s);
    if (text === undefined) return undefined;
    const bytes = Buffer.from(text, 'utf8');
    const body: Body = { bytes, hash: sha256Hex(bytes).slice(0, 32) };
    if (key !== undefined) {
      if (this.answers.size >= CACHED_ANSWERS) this.answers.delete(this.answers.keys().next().value!);
      this.answers.set(key, body);
    }
    return body;
  }

  fixed(name: keyof typeof FIXED): Body {
    return this.answer(name, FIXED[name])!;
  }

  byFamily(name: keyof typeof BY_FAMILY, family: string | undefined): Body {
    const id = familyOr(this.current().a, family);
    return this.answer(`${name} ${id}`, (s) => BY_FAMILY[name](s, id))!;
  }
}

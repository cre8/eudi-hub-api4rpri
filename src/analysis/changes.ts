import type { Changes, EventKind, Quality, Topic } from './contract';
import { QUALITY_RULES } from './quality';
import type { QualityIssue, RegisterEvent } from './types';
import { type Paging, eventView, pageOf } from './views';

const TOPICS: Topic[] = ['request', 'use', 'attestation', 'party', 'certificate', 'removed'];

/** Kinds that came with revision 2 of the contract, for readers that ask for them. */
const EXTENDED_KINDS: readonly EventKind[] = ['credential-requested', 'rp-changed'];

/** What a reader that does not ask for the extended kinds is told. */
export const basicEvents = (events: RegisterEvent[]): RegisterEvent[] => events.filter((e) => !EXTENDED_KINDS.includes(e.kind));

/** What an event is about, for the tags and the topic filter. */
export function topicOf(kind: EventKind): Topic {
  return (
    kind === 'credential-requested' ? 'request'
    : kind.startsWith('certificate-') ? 'certificate'
    : kind.endsWith('-removed') ? 'removed'
    : kind.startsWith('use-') ? 'use'
    : kind.startsWith('attestation-') ? 'attestation'
    : 'party'
  );
}

const monthOf = (e: RegisterEvent) => e.at.slice(0, 7);

/** The parties in the register with an event in the month (YYYY-MM): what the search's "Changed in" filter lists. */
export function partiesChangedIn(events: RegisterEvent[], month: string, registered: (id: string) => boolean): Set<string> {
  return new Set(events.filter((e) => e.at.startsWith(month) && registered(e.rpId)).map((e) => e.rpId));
}

/** The months with events, newest first. */
export const eventMonths = (events: RegisterEvent[]) => [...new Set(events.map(monthOf))].sort().reverse();

export interface ChangesFilter {
  topic?: string;
  kind?: string;
  /** YYYY-MM */
  month?: string;
  /** The hub's id of a party, also of one that is no longer registered. */
  party?: string;
  extended?: boolean;
}

/** `events` are all events, newest first. */
export function changes(events: RegisterEvent[], { topic, kind, month, party, extended }: ChangesFilter, paging: Paging, registered: (id: string) => boolean): Changes {
  const told = extended ? events : basicEvents(events);
  const shown = told.filter((e) => (!party || e.rpId === party) && (!kind || e.kind === kind) && (!topic || topicOf(e.kind) === topic) && (!month || e.at.startsWith(month)));
  const months = new Map<string, { total: number; topics: Map<Topic, number> }>();
  for (const e of shown) {
    let m = months.get(monthOf(e));
    if (!m) months.set(monthOf(e), (m = { total: 0, topics: new Map() }));
    m.total++;
    m.topics.set(topicOf(e.kind), (m.topics.get(topicOf(e.kind)) ?? 0) + 1);
  }
  // Counted over all events of the month: it is what the search lists for the month.
  const parties = new Map([...months.keys()].map((m) => [m, new Set<string>()]));
  for (const e of events) if (registered(e.rpId)) parties.get(monthOf(e))?.add(e.rpId);

  const topics = new Set(told.map((e) => topicOf(e.kind)));
  return {
    months: [...months].map(([m, x]) => ({
      month: m,
      total: x.total,
      parties: parties.get(m)!.size,
      topics: [...x.topics].map(([t, total]) => ({ topic: t, total })).sort((p, q) => q.total - p.total),
    })),
    events: pageOf(shown, paging, eventView),
    options: { topics: TOPICS.filter((t) => topics.has(t)), kinds: [...new Set(told.map((e) => e.kind))], months: eventMonths(told) },
  };
}

/** The parties with a finding of the rule: what the search's "Data quality" filter lists. */
export const partiesWithFinding = (issues: QualityIssue[], rule: string): Set<string> => new Set(issues.filter((q) => q.rule === rule).map((q) => q.rpId));

/** The rules with findings, in the order of QUALITY_RULES. */
export function findingRules(issues: QualityIssue[]): string[] {
  const found = new Set(issues.map((q) => q.rule));
  return Object.keys(QUALITY_RULES).filter((r) => found.has(r));
}

export function findings(issues: QualityIssue[], rule: string | undefined, paging: Paging): Quality['rules'][number]['findings'] {
  return pageOf(rule ? issues.filter((q) => q.rule === rule) : issues, paging, (q) => ({ party: { id: q.rpId, name: q.rpName }, detail: q.detail }));
}

export function quality(issues: QualityIssue[], paging: Paging): Quality {
  return { rules: findingRules(issues).map((rule) => ({ rule, parties: partiesWithFinding(issues, rule).size, findings: findings(issues, rule, paging) })) };
}

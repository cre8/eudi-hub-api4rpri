import type { Analytics } from '../lib/analytics.ts';
import type { EventKind, RegisterEvent } from '../lib/types.ts';
import { type Html, L, LH, date, fmt, html, locale, pick, plural, route, truncate } from '../ui/dom.ts';
import { certKindLabel, pageHeader, rpHref } from '../ui/parts.ts';

const EVENT_LABELS: Record<EventKind, [string, string]> = {
  'rp-first-seen': ['First record of the party', 'Erster Eintrag des Beteiligten'],
  'rp-added': ['Party appeared', 'Beteiligter neu im Register'],
  'rp-removed': ['Party removed', 'Beteiligter entfernt'],
  'rp-status': ['Party status changed', 'Status des Beteiligten geändert'],
  'use-registered': ['Intended use registered', 'Beabsichtigte Verwendung registriert'],
  'use-removed': ['Intended use removed', 'Beabsichtigte Verwendung entfernt'],
  'use-status': ['Intended use status changed', 'Status einer Verwendung geändert'],
  'attestation-registered': ['Provided attestation registered', 'Ausgestellter Nachweis registriert'],
  'attestation-removed': ['Provided attestation removed', 'Ausgestellter Nachweis entfernt'],
  'certificate-revoked': ['Certificate revoked', 'Zertifikat widerrufen'],
  'certificate-revocation-scheduled': ['Certificate revocation scheduled', 'Widerruf des Zertifikats angekündigt'],
};

export const eventLabel = (kind: EventKind) => L(...EVENT_LABELS[kind]);

/** The event's detail in the chosen language where the register has both. */
function detail(a: Analytics, e: RegisterEvent): string {
  if (e.useId) {
    const use = a.rp(e.rpId)?.uses.find((u) => u.id === e.useId);
    if (use) return `"${truncate(pick(use.purpose), 90)}"`;
  }
  if (e.kind.startsWith('certificate-')) return e.detail.replace(/^(\w+_certificate)/, (k) => certKindLabel(k));
  return e.detail;
}

type Topic = 'certificate' | 'removed' | 'use' | 'attestation' | 'party';
const TOPICS: Record<Topic, [string, string]> = {
  use: ['Use', 'Verwendung'],
  attestation: ['Attestation', 'Nachweis'],
  party: ['Party', 'Beteiligter'],
  certificate: ['Certificate', 'Zertifikat'],
  removed: ['Removed', 'Entfernt'],
};

/** What an event is about, for its colour, tag and the topic filter. */
function eventGroup(kind: EventKind): { topic: Topic; tone: string; tag: string } {
  const topic: Topic =
    kind.startsWith('certificate-') ? 'certificate'
    : kind.endsWith('-removed') ? 'removed'
    : kind.startsWith('use-') ? 'use'
    : kind.startsWith('attestation-') ? 'attestation'
    : 'party';
  const tone =
    kind === 'certificate-revocation-scheduled' ? 'var(--tone-neutral)'
    : topic === 'certificate' || topic === 'removed' ? 'var(--tone-gone)'
    : topic === 'use' ? (kind === 'use-registered' ? 'var(--tone-new)' : 'var(--tone-neutral)')
    : topic === 'attestation' ? 'var(--tone-issue)'
    : kind === 'rp-status' ? 'var(--tone-neutral)' : 'var(--tone-party)';
  return { topic, tone, tag: L(...TOPICS[topic]) };
}

export const monthName = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(locale(), { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The parties in the register with an event in the month (YYYY-MM): what the search's "Changed in" filter lists. */
export function partiesChangedIn(a: Analytics, ym: string): Set<string> {
  return new Set(a.register.events.filter((e) => e.at.startsWith(ym) && a.rp(e.rpId)).map((e) => e.rpId));
}

/** The months with events, newest first. */
export const eventMonths = (a: Analytics) => [...new Set(a.register.events.map((e) => e.at.slice(0, 7)))].sort().reverse();

/** A feed of events, newest first. A date is printed once for all events of that day. */
export function eventList(a: Analytics, events: RegisterEvent[]): Html {
  if (events.length === 0) return html`<p class="empty">${L('No changes.', 'Keine Änderungen.')}</p>`;
  return html`<ol class="events">${events.map((e, i) => {
    const g = eventGroup(e.kind);
    const d = detail(a, e);
    const sameDay = i > 0 && events[i - 1]!.at.slice(0, 10) === e.at.slice(0, 10);
    return html`<li style="--c:${g.tone}"${sameDay ? html` class="same-day"` : ''}>
      <time datetime="${e.at}">${date(e.at)}</time>
      <span class="event-dot" aria-hidden="true"></span>
      <div class="event-body"><a href="${rpHref(e.rpId)}">${e.rpName}</a> · <span class="event-kind">${eventLabel(e.kind)}</span>${d ? html`<span class="event-detail">${d}</span>` : ''}</div>
      <span class="tag" aria-hidden="true">${g.tag}</span>
    </li>`;
  })}</ol>`;
}

export interface ChangesParams {
  kind?: string;
  /** What the events are about, as the tags group them: use, attestation, party, certificate, removed. */
  topic?: string;
  /** YYYY-MM */
  month?: string;
}

export function changesPage(a: Analytics, p: ChangesParams = {}): Html {
  const { kind, topic, month } = p;
  const { events, snapshots } = a.register;
  const shown = events.filter(
    (e) => (!kind || e.kind === kind) && (!topic || eventGroup(e.kind).topic === topic) && (!month || e.at.startsWith(month)),
  );
  const kinds = [...new Set(events.map((e) => e.kind))];
  const topics = (Object.keys(TOPICS) as Topic[]).filter((t) => events.some((e) => eventGroup(e.kind).topic === t));
  const n = snapshots.length;
  const months = new Map<string, RegisterEvent[]>();
  for (const e of shown) months.set(e.at.slice(0, 7), [...(months.get(e.at.slice(0, 7)) ?? []), e]);
  // What happened in a month, by what the events are about. Each number opens that month's events of the topic.
  const summary = (ym: string, list: RegisterEvent[]) => {
    const groups = new Map<Topic, { tone: string; tag: string; n: number }>();
    for (const e of list) {
      const g = eventGroup(e.kind);
      const entry = groups.get(g.topic) ?? { tone: g.tone, tag: g.tag, n: 0 };
      entry.n++;
      groups.set(g.topic, entry);
    }
    return html`<ul class="legend month-summary">${[...groups.entries()]
      .sort((x, y) => y[1].n - x[1].n)
      .map(([t, g]) => html`<li style="--c:${g.tone}"><a href="${route('changes', { topic: t, month: ym })}">${g.tag}<b>${fmt(g.n)}</b></a></li>`)}</ul>`;
  };
  // The parties behind a month's events, in the search. Only for all events: a filtered month counts fewer.
  const parties = (ym: string) => {
    const size = partiesChangedIn(a, ym).size;
    return size ? html` <a class="head-parties" href="${route('search', { changed: ym })}">${plural(size, L('organisation', 'Organisation'), L('organisations', 'Organisationen'))}</a>` : '';
  };
  const select = (name: string, label: string, value: string | undefined, options: [string, string][]) =>
    html`<label class="filter"><span>${label}</span><select name="${name}">
      <option value="">${L('All', 'Alle')}</option>
      ${options.map(([v, l]) => html`<option value="${v}"${v === value ? html` selected` : ''}>${l}</option>`)}
    </select></label>`;
  return html`
    ${pageHeader(
      L('Changes', 'Änderungen'),
      LH(
        html`Dates the register gives (registrations, revocations, also ones it announces for a later day) and changes found by comparing nightly crawls (removals, status changes, new parties). Crawl history starts ${date(snapshots[0])}, ${plural(n, 'snapshot', 'snapshots')} so far.`,
        html`Daten, die das Register selbst nennt (Registrierungen, Widerrufe, auch für einen späteren Tag angekündigte), und Änderungen aus dem Vergleich der nächtlichen Abrufe (Entfernungen, Statuswechsel, neue Beteiligte). Die Abrufhistorie beginnt am ${date(snapshots[0])}, bisher ${plural(n, 'Abruf', 'Abrufe')}.`,
      ),
    )}
    <form class="inline-form" data-nav="changes">
      ${select('topic', L('Topic', 'Thema'), topic, topics.map((t) => [t, L(...TOPICS[t])]))}
      ${select('kind', L('Kind', 'Art'), kind, kinds.map((k) => [k, eventLabel(k)]))}
      ${select('month', L('Month', 'Monat'), month, eventMonths(a).map((ym) => [ym, monthName(ym)]))}
    </form>
    <p class="result-count" role="status">${plural(shown.length, L('event', 'Ereignis'), L('events', 'Ereignisse'))}${
      months.size > 1 ? html` · ${[...months.keys()].map((ym, i) => html`${i ? ' · ' : ''}<a href="#month-${ym}" data-anchor>${monthName(ym)}</a>`)}` : ''
    }</p>
    ${shown.length === 0 ? html`<section class="card">${eventList(a, [])}</section>` : ''}
    ${[...months.entries()].map(
      ([ym, list]) => html`<section class="card" id="month-${ym}">
        <div class="section-head"><h2>${monthName(ym)} <span class="count">${list.length}</span>${kind || topic ? '' : parties(ym)}</h2>${kind || topic ? '' : summary(ym, list)}</div>
        ${eventList(a, list)}
      </section>`,
    )}`;
}

import type { Received } from '../lib/api.ts';
import type { Changes, EventKind, EventView, Topic } from '../lib/contract.ts';
import { type Html, L, LH, date, fmt, html, locale, pick, plural, route, truncate } from '../ui/dom.ts';
import { type MoreList, moreButton } from '../ui/more.ts';
import { certKindLabel, pageHeader, rpHref } from '../ui/parts.ts';
import type { At, PageModule } from './page.ts';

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
function detail(e: EventView): string {
  if (e.purpose) return `"${truncate(pick(e.purpose), 90)}"`;
  if (e.kind.startsWith('certificate-')) return e.detail.replace(/^(\w+_certificate)/, (k) => certKindLabel(k));
  return e.detail;
}

const TOPICS: Record<Topic, { label: [string, string]; tone: string }> = {
  use: { label: ['Use', 'Verwendung'], tone: 'var(--tone-new)' },
  attestation: { label: ['Attestation', 'Nachweis'], tone: 'var(--tone-issue)' },
  party: { label: ['Party', 'Beteiligter'], tone: 'var(--tone-party)' },
  certificate: { label: ['Certificate', 'Zertifikat'], tone: 'var(--tone-gone)' },
  removed: { label: ['Removed', 'Entfernt'], tone: 'var(--tone-gone)' },
};

const topicLabel = (topic: Topic) => L(...TOPICS[topic].label);

/** What an event is about, for its colour and tag. */
function topicOf(kind: EventKind): Topic {
  return (
    kind.startsWith('certificate-') ? 'certificate'
    : kind.endsWith('-removed') ? 'removed'
    : kind.startsWith('use-') ? 'use'
    : kind.startsWith('attestation-') ? 'attestation'
    : 'party'
  );
}

/** Events that neither add nor end anything stand back. */
const NEUTRAL: readonly EventKind[] = ['certificate-revocation-scheduled', 'use-status', 'rp-status'];
const toneOf = (kind: EventKind) => (NEUTRAL.includes(kind) ? 'var(--tone-neutral)' : TOPICS[topicOf(kind)].tone);

export const monthName = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(locale(), { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The entries of a feed, newest first. A date is printed once for all events of that day; `before` is the day of the entry above. */
function eventItems(events: EventView[], before = ''): Html {
  return html`${events.map((e, i) => {
    const d = detail(e);
    const sameDay = (events[i - 1]?.at ?? before).slice(0, 10) === e.at.slice(0, 10);
    return html`<li style="--c:${toneOf(e.kind)}"${sameDay ? html` class="same-day"` : ''}>
      <time datetime="${e.at}">${date(e.at)}</time>
      <span class="event-dot" aria-hidden="true"></span>
      <div class="event-body"><a href="${rpHref(e.party.id)}">${e.party.name}</a> · <span class="event-kind">${eventLabel(e.kind)}</span>${d ? html`<span class="event-detail">${d}</span>` : ''}</div>
      <span class="tag" aria-hidden="true">${topicLabel(topicOf(e.kind))}</span>
    </li>`;
  })}`;
}

const feed = (events: EventView[]) => html`<ol class="events">${eventItems(events)}</ol>`;

/** A feed of events, newest first, or a note that there are none. */
export const eventList = (events: EventView[]): Html => (events.length ? feed(events) : html`<p class="empty">${L('No changes.', 'Keine Änderungen.')}</p>`);

/** The rest of a month's events; the button is called `events:<YYYY-MM>`. */
const moreEvents: MoreList<EventView> = {
  async load(api, { params }, month, slice) {
    const { meta, data } = await api.changes({ ...params, month }, slice);
    return { meta, data: data.events };
  },
  items: (_v, items, _at, _month, last) => eventItems(items, last?.querySelector('time')?.dateTime),
};

/** Parameters: `kind`, `topic` as the tags group the events, and `month` as YYYY-MM. */
export const changesPage: PageModule<Received<Changes>> = {
  section: 'changes',
  load: (api, { params }) => api.changes(params),
  title: () => L('Changes', 'Änderungen'),
  render: (_v, answer, at) => changes(answer, at),
  lists: { events: moreEvents },
};

function changes({ data, meta }: Received<Changes>, { params: { kind, topic, month } }: At): Html {
  const { months, options } = data;
  const { total, limit, items } = data.events;
  type Month = Changes['months'][number];
  // The newest events come with the page. An older month can have none of its events there; its button loads them.
  const here = (m: Month) => items.filter((e) => e.at.startsWith(m.month));
  const list = (m: Month) => html`${feed(here(m))}${moreButton(`events:${m.month}`, { total: m.total, offset: 0, limit, items: here(m) }, meta.state)}`;
  // A topic has the colour of its newest event, so that revocations which are only announced do not look like done ones.
  const tone = (m: Month, topic: Topic) => {
    const newest = here(m).find((e) => topicOf(e.kind) === topic);
    return newest ? toneOf(newest.kind) : TOPICS[topic].tone;
  };
  // What happened in a month, by what the events are about. Each number opens that month's events of the topic.
  const summary = (m: Month) =>
    html`<ul class="legend month-summary">${m.topics.map(
      (t) => html`<li style="--c:${tone(m, t.topic)}"><a href="${route('changes', { topic: t.topic, month: m.month })}">${topicLabel(t.topic)}<b>${fmt(t.total)}</b></a></li>`,
    )}</ul>`;
  // The parties behind a month's events, in the search. Only for all events: a filtered month counts fewer.
  const parties = (m: Month) =>
    m.parties
      ? html` <a class="head-parties" href="${route('search', { changed: m.month })}">${plural(m.parties, L('organisation', 'Organisation'), L('organisations', 'Organisationen'))}</a>`
      : '';
  const select = (name: string, label: string, value: string | undefined, options: [string, string][]) =>
    html`<label class="filter"><span>${label}</span><select name="${name}">
      <option value="">${L('All', 'Alle')}</option>
      ${options.map(([v, l]) => html`<option value="${v}"${v === value ? html` selected` : ''}>${l}</option>`)}
    </select></label>`;
  return html`
    ${pageHeader(
      L('Changes', 'Änderungen'),
      LH(
        html`Dates the register gives (registrations, revocations, also ones it announces for a later day) and changes found by comparing register states (removals, status changes, new parties). The history starts ${date(meta.historySince)}, ${plural(meta.recordedStates, 'register state', 'register states')} so far.`,
        html`Daten, die das Register selbst nennt (Registrierungen, Widerrufe, auch für einen späteren Tag angekündigte), und Änderungen aus dem Vergleich der Registerstände (Entfernungen, Statuswechsel, neue Beteiligte). Die Historie beginnt am ${date(meta.historySince)}, bisher ${plural(meta.recordedStates, 'Registerstand', 'Registerstände')}.`,
      ),
    )}
    <form class="inline-form" data-nav="changes">
      ${select('topic', L('Topic', 'Thema'), topic, options.topics.map((t) => [t, topicLabel(t)]))}
      ${select('kind', L('Kind', 'Art'), kind, options.kinds.map((k) => [k, eventLabel(k)]))}
      ${select('month', L('Month', 'Monat'), month, options.months.map((ym) => [ym, monthName(ym)]))}
    </form>
    <p class="result-count" role="status">${plural(total, L('event', 'Ereignis'), L('events', 'Ereignisse'))}${
      months.length > 1 ? html` · ${months.map(({ month: ym }, i) => html`${i ? ' · ' : ''}<a href="#month-${ym}" data-anchor>${monthName(ym)}</a>`)}` : ''
    }</p>
    ${total === 0 ? html`<section class="card">${eventList([])}</section>` : ''}
    ${months.map(
      (m) => html`<section class="card" id="month-${m.month}">
        <div class="section-head"><h2>${monthName(m.month)} <span class="count">${m.total}</span>${kind || topic ? '' : parties(m)}</h2>${kind || topic ? '' : summary(m)}</div>
        ${list(m)}
      </section>`,
    )}`;
}

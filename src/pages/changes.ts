import type { Analytics } from '../lib/analytics.ts';
import type { EventKind, RegisterEvent } from '../lib/types.ts';
import { type Html, L, LH, date, fmt, html, locale, pick, plural, truncate } from '../ui/dom.ts';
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
};

export const eventLabel = (kind: EventKind) => L(...EVENT_LABELS[kind]);

/** The event's detail in the chosen language where the register has both. */
function detail(a: Analytics, e: RegisterEvent): string {
  if (e.useId) {
    const use = a.rp(e.rpId)?.uses.find((u) => u.id === e.useId);
    if (use) return `"${truncate(pick(use.purpose), 90)}"`;
  }
  if (e.kind === 'certificate-revoked') return e.detail.replace(/^(\w+_certificate)/, (k) => certKindLabel(k));
  return e.detail;
}

/** What an event is about, for its colour and tag. */
function eventGroup(kind: EventKind): { tone: string; tag: string } {
  if (kind === 'certificate-revoked') return { tone: 'var(--tone-gone)', tag: L('Certificate', 'Zertifikat') };
  if (kind.endsWith('-removed')) return { tone: 'var(--tone-gone)', tag: L('Removed', 'Entfernt') };
  if (kind.startsWith('use-')) return { tone: kind === 'use-registered' ? 'var(--tone-new)' : 'var(--tone-neutral)', tag: L('Use', 'Verwendung') };
  if (kind.startsWith('attestation-')) return { tone: 'var(--tone-issue)', tag: L('Attestation', 'Nachweis') };
  return { tone: kind === 'rp-status' ? 'var(--tone-neutral)' : 'var(--tone-party)', tag: L('Party', 'Beteiligter') };
}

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

export function changesPage(a: Analytics, kind?: string): Html {
  const { events, snapshots } = a.register;
  const shown = kind ? events.filter((e) => e.kind === kind) : events;
  const kinds = [...new Set(events.map((e) => e.kind))];
  const n = snapshots.length;
  const months = new Map<string, RegisterEvent[]>();
  for (const e of shown) months.set(e.at.slice(0, 7), [...(months.get(e.at.slice(0, 7)) ?? []), e]);
  const monthName = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(locale(), { month: 'long', year: 'numeric', timeZone: 'UTC' });
  // What happened in a month, by what the events are about.
  const summary = (list: RegisterEvent[]) => {
    const groups = new Map<string, { tone: string; n: number }>();
    for (const e of list) {
      const g = eventGroup(e.kind);
      const entry = groups.get(g.tag) ?? { tone: g.tone, n: 0 };
      entry.n++;
      groups.set(g.tag, entry);
    }
    return html`<ul class="legend month-summary">${[...groups.entries()]
      .sort((x, y) => y[1].n - x[1].n)
      .map(([tag, g]) => html`<li style="--c:${g.tone}">${tag}<b>${fmt(g.n)}</b></li>`)}</ul>`;
  };
  return html`
    ${pageHeader(
      L('Changes', 'Änderungen'),
      LH(
        html`Dates the register gives (registrations, revocations) and changes found by comparing nightly crawls (removals, status changes, new parties). Crawl history starts ${date(snapshots[0])}, ${plural(n, 'snapshot', 'snapshots')} so far.`,
        html`Daten, die das Register selbst nennt (Registrierungen, Widerrufe), und Änderungen aus dem Vergleich der nächtlichen Abrufe (Entfernungen, Statuswechsel, neue Beteiligte). Die Abrufhistorie beginnt am ${date(snapshots[0])}, bisher ${plural(n, 'Abruf', 'Abrufe')}.`,
      ),
    )}
    <form class="inline-form" data-nav="changes"><label class="filter"><span>${L('Kind', 'Art')}</span><select name="kind">
      <option value="">${L('All', 'Alle')}</option>
      ${kinds.map((k) => html`<option value="${k}"${k === kind ? html` selected` : ''}>${eventLabel(k)}</option>`)}
    </select></label></form>
    <p class="result-count" role="status">${plural(shown.length, L('event', 'Ereignis'), L('events', 'Ereignisse'))}${
      months.size > 1 ? html` · ${[...months.keys()].map((ym, i) => html`${i ? ' · ' : ''}<a href="#month-${ym}" data-anchor>${monthName(ym)}</a>`)}` : ''
    }</p>
    ${shown.length === 0 ? html`<section class="card">${eventList(a, [])}</section>` : ''}
    ${[...months.entries()].map(
      ([ym, list]) => html`<section class="card" id="month-${ym}">
        <div class="section-head"><h2>${monthName(ym)} <span class="count">${list.length}</span></h2>${kind ? '' : summary(list)}</div>
        ${eventList(a, list)}
      </section>`,
    )}`;
}

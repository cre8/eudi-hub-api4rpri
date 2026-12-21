import type { Analytics } from '../lib/analytics.ts';
import type { EventKind, RegisterEvent } from '../lib/types.ts';
import { type Html, L, LH, date, html, pick, plural, truncate } from '../ui/dom.ts';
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

export function eventList(a: Analytics, events: RegisterEvent[]): Html {
  if (events.length === 0) return html`<p class="empty">${L('No changes.', 'Keine Änderungen.')}</p>`;
  return html`<ol class="events">${events.map(
    (e) => html`<li>
      <time datetime="${e.at}">${date(e.at)}</time>
      <span class="event-kind">${eventLabel(e.kind)}</span>
      <a href="${rpHref(e.rpId)}">${e.rpName}</a>
      <span class="muted">${detail(a, e)}</span>
    </li>`,
  )}</ol>`;
}

export function changesPage(a: Analytics, kind?: string): Html {
  const { events, snapshots } = a.register;
  const shown = kind ? events.filter((e) => e.kind === kind) : events;
  const kinds = [...new Set(events.map((e) => e.kind))];
  const n = snapshots.length;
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
    <p class="result-count" role="status">${plural(shown.length, L('event', 'Ereignis'), L('events', 'Ereignisse'))}</p>
    <section class="card">${eventList(a, shown)}</section>`;
}

import type { Analytics } from '../lib/analytics.ts';
import type { EventKind, RegisterEvent } from '../lib/types.ts';
import { type Html, date, html, plural } from '../ui/dom.ts';
import { pageHeader, rpHref } from '../ui/parts.ts';

export const EVENT_LABELS: Record<EventKind, string> = {
  'rp-first-seen': 'First record of the party',
  'rp-added': 'Party appeared',
  'rp-removed': 'Party removed',
  'rp-status': 'Party status changed',
  'use-registered': 'Intended use registered',
  'use-removed': 'Intended use removed',
  'use-status': 'Intended use status changed',
  'attestation-registered': 'Provided attestation registered',
  'attestation-removed': 'Provided attestation removed',
  'certificate-revoked': 'Certificate revoked',
};

export function eventList(_a: Analytics, events: RegisterEvent[]): Html {
  if (events.length === 0) return html`<p class="empty">No changes.</p>`;
  return html`<ol class="events">${events.map(
    (e) => html`<li>
      <time datetime="${e.at}">${date(e.at)}</time>
      <span class="event-kind">${EVENT_LABELS[e.kind]}</span>
      <a href="${rpHref(e.rpId)}">${e.rpName}</a>
      <span class="muted">${e.detail}</span>
    </li>`,
  )}</ol>`;
}

export function changesPage(a: Analytics, kind?: string): Html {
  const { events, snapshots } = a.register;
  const shown = kind ? events.filter((e) => e.kind === kind) : events;
  const kinds = [...new Set(events.map((e) => e.kind))];
  return html`
    ${pageHeader('Changes', html`Dates the register gives (registrations, revocations) and changes found by comparing nightly crawls (removals, status changes, new parties). Crawl history starts ${date(snapshots[0])}, ${plural(snapshots.length, 'snapshot')} so far.`)}
    <form class="inline-form" data-nav="changes"><label class="filter"><span>Kind</span><select name="kind">
      <option value="">All</option>
      ${kinds.map((k) => html`<option value="${k}"${k === kind ? html` selected` : ''}>${EVENT_LABELS[k]}</option>`)}
    </select></label></form>
    <p class="result-count" role="status">${plural(shown.length, 'event')}</p>
    <section class="card">${eventList(a, shown)}</section>`;
}

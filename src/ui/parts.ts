import { ROLE_LABELS, type rolesOf, type Analytics } from '../lib/analytics.ts';
import { categoryLabel } from '../lib/categories.ts';
import { byGroup, childrenOf, fieldGroup, hasFieldLabel } from '../lib/fields.ts';
import type { IntendedUse, RelyingParty } from '../lib/types.ts';
import { type Html, L, date, extLink, html, pick, preferredLang, route } from './dom.ts';

/** An organisation's page; a field is marked there in the intended uses that ask for it. */
export const rpHref = (id: string, field?: string) => route(`rp/${encodeURIComponent(id)}`, { field });
export const familyHref = (id: string) => route(`credential/${encodeURIComponent(id)}`);
export const claimHref = (key: string) => route(`field/${encodeURIComponent(key)}`);

export function rpLink(rp: RelyingParty): Html {
  return html`<a href="${rpHref(rp.id)}">${rp.name}</a>`;
}

export function roleLabel(role: ReturnType<typeof rolesOf>): string {
  return ROLE_LABELS[role][preferredLang()];
}

export function catLabel(id: string): string {
  return categoryLabel(id, preferredLang());
}

const STATUS: Record<string, [string, string]> = {
  valid: ['valid', 'gültig'],
  revoked: ['revoked', 'widerrufen'],
  expired: ['expired', 'abgelaufen'],
  active: ['active', 'aktiv'],
  suspended: ['suspended', 'ausgesetzt'],
};

/** A status word from the register, translated when it is a known one. */
export function statusLabel(status: string): string {
  const s = STATUS[status];
  return s ? L(s[0], s[1]) : status;
}

export function certKindLabel(kind: string): string {
  if (kind === 'registration_certificate') return L('Registration certificate', 'Registrierungszertifikat');
  if (kind === 'access_certificate') return L('Access certificate', 'Zugangszertifikat');
  return kind.replace(/_/g, ' ');
}

/** Fields as chips with plain names, related fields next to each other; the registered path is the tooltip. */
export function claimChips(a: Analytics, keys: Iterable<string>, highlight?: string | (string | undefined)[]): Html {
  const marked = new Set([highlight].flat());
  const sorted = byGroup(new Set(keys));
  return html`<ul class="chips">${sorted.map((k, i) => {
    const on = marked.has(k) || childrenOf(k)?.some((c) => marked.has(c));
    const gap = i > 0 && fieldGroup(k) !== fieldGroup(sorted[i - 1]!);
    return html`<li${gap ? html` class="chip-gap"` : ''}><a class="chip${on ? ' chip-on' : ''}" href="${claimHref(k)}" title="${a.claimPath(k)}">${a.claimLabel(k)}</a></li>`;
  })}</ul>`;
}

/** The plain name, followed by the registered path when the two differ. */
export function claimName(a: Analytics, key: string): Html {
  return html`${a.claimLabel(key)}${hasFieldLabel(key) ? html` <code class="path">${a.claimPath(key)}</code>` : ''}`;
}

export function categoryChips(ids: string[]): Html {
  return html`<ul class="chips">${ids.map((id) => html`<li><a class="chip chip-quiet" href="${route('search', { category: id })}">${catLabel(id)}</a></li>`)}</ul>`;
}

const FORMAT_LABELS: Record<string, string> = { 'dc+sd-jwt': 'SD-JWT VC', mso_mdoc: 'mdoc' };
export const formatLabel = (f: string) => FORMAT_LABELS[f] ?? f;

/** One intended use: purpose, categories, and the credentials with their fields. */
export function useCard(a: Analytics, rp: RelyingParty, use: IntendedUse, opts: { showRp?: boolean; highlight?: string | (string | undefined)[] } = {}): Html {
  const purpose = pick(use.purpose);
  return html`<article class="use">
    <header>
      ${opts.showRp ? html`<h4>${rpLink(rp)}</h4>` : ''}
      <p class="purpose">${purpose || html`<em>${L('No purpose text', 'Kein Zwecktext')}</em>`}</p>
    </header>
    ${categoryChips(use.categories)}
    ${use.credentials.map(
      (c) => html`<div class="cred">
        <div class="cred-head"><a href="${familyHref(c.family)}">${a.familyLabel(c.family)}</a>
          <span class="muted">${formatLabel(c.format)} · <code>${c.type}</code></span></div>
        ${c.claims.length > 0 ? claimChips(a, c.claims.map((cl) => cl.key), opts.highlight) : html`<p class="muted">${L('No fields listed', 'Keine Felder angegeben')}</p>`}
      </div>`,
    )}
    <footer class="muted">${L('Registered', 'Registriert am')} ${date(use.createdAt)} · ${statusLabel(use.status)}${
      use.privacyPolicy
        ? html` · ${extLink(use.privacyPolicy, L('Privacy policy', 'Datenschutzerklärung'))}`
        : ` · ${L('no privacy policy', 'keine Datenschutzerklärung')}`
    }</footer>
  </article>`;
}

/** The page's head band: title, an optional intro, and extra markup such as badges below. */
export function pageHeader(title: string, intro?: string | Html, extra?: Html): Html {
  return html`<header class="page-head"><h1 tabindex="-1">${title}</h1>${intro ? html`<p class="lead">${intro}</p>` : ''}${extra ?? ''}</header>`;
}

export function notFound(what: string): Html {
  return html`${pageHeader(L('Not found', 'Nicht gefunden'))}<p>${what} ${L('is not in the current register.', 'ist nicht im aktuellen Register.')} <a href="#/">${L('Back to the overview', 'Zurück zur Übersicht')}</a></p>`;
}

import type { Analytics } from '../lib/analytics.ts';
import { categoryLabel } from '../lib/categories.ts';
import type { IntendedUse, RelyingParty } from '../lib/types.ts';
import { type Html, date, extLink, html, pick, route } from './dom.ts';

export const rpHref = (id: string) => route(`rp/${encodeURIComponent(id)}`);
export const familyHref = (id: string) => route(`credential/${encodeURIComponent(id)}`);
export const claimHref = (key: string) => route(`field/${encodeURIComponent(key)}`);

export function rpLink(rp: RelyingParty): Html {
  return html`<a href="${rpHref(rp.id)}">${rp.name}</a>`;
}

export function claimChips(a: Analytics, keys: Iterable<string>, highlight?: string): Html {
  return html`<ul class="chips">${[...keys].map(
    (k) => html`<li><a class="chip${k === highlight ? ' chip-on' : ''}" href="${claimHref(k)}">${a.claimLabel(k)}</a></li>`,
  )}</ul>`;
}

export function categoryChips(ids: string[]): Html {
  return html`<ul class="chips">${ids.map((id) => html`<li><a class="chip chip-quiet" href="${route('search', { category: id })}">${categoryLabel(id)}</a></li>`)}</ul>`;
}

const FORMAT_LABELS: Record<string, string> = { 'dc+sd-jwt': 'SD-JWT VC', mso_mdoc: 'mdoc' };
export const formatLabel = (f: string) => FORMAT_LABELS[f] ?? f;

/** One intended use: purpose, categories, and the credentials with their fields. */
export function useCard(a: Analytics, rp: RelyingParty, use: IntendedUse, opts: { showRp?: boolean; highlight?: string } = {}): Html {
  const purpose = pick(use.purpose);
  return html`<article class="use">
    <header>
      ${opts.showRp ? html`<h4>${rpLink(rp)}</h4>` : ''}
      <p class="purpose">${purpose || html`<em>No purpose text</em>`}</p>
    </header>
    ${categoryChips(use.categories)}
    ${use.credentials.map(
      (c) => html`<div class="cred">
        <div class="cred-head"><a href="${familyHref(c.family)}">${a.familyLabel(c.family)}</a>
          <span class="muted">${formatLabel(c.format)} · <code>${c.type}</code></span></div>
        ${c.claims.length > 0 ? claimChips(a, c.claims.map((cl) => cl.key), opts.highlight) : html`<p class="muted">No fields listed</p>`}
      </div>`,
    )}
    <footer class="muted">Registered ${date(use.createdAt)} · ${use.status}${use.privacyPolicy ? html` · ${extLink(use.privacyPolicy, 'Privacy policy')}` : ' · no privacy policy'}</footer>
  </article>`;
}

export function pageHeader(title: string, intro?: string | Html): Html {
  return html`<header class="page-head"><h1 tabindex="-1">${title}</h1>${intro ? html`<p class="lead">${intro}</p>` : ''}</header>`;
}

export function notFound(what: string): Html {
  return html`${pageHeader('Not found')}<p>${what} is not in the current register. <a href="#/">Back to the overview</a></p>`;
}

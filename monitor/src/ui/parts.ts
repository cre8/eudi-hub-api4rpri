import type { PartyList, PartyRef, Role, UseView } from '../lib/contract.ts';
import type { Vocabulary } from '../lib/vocabulary.ts';
import { type Html, L, date, extLink, fmt, html, pick, route } from './dom.ts';

/** An organisation's page; a field is marked there in the intended uses that ask for it. */
export const rpHref = (id: string, field?: string) => route(`rp/${encodeURIComponent(id)}`, { field });
export const familyHref = (id: string) => route(`credential/${encodeURIComponent(id)}`);
export const claimHref = (key: string) => route(`field/${encodeURIComponent(key)}`);

export function rpLink(rp: PartyRef): Html {
  return html`<a href="${rpHref(rp.id)}">${rp.name}</a>`;
}

/** Names with commas between them. A cut list ends with how many are missing, which leads to all of them. */
export function partyLinks(list: PartyList, allHref: string): Html {
  const left = list.total - list.items.length;
  return html`${list.items.map((p, i) => html`${i ? ', ' : ''}${rpLink(p)}`)}${
    left > 0 ? html` ${L('and', 'und')} <a href="${allHref}">${L(`${fmt(left)} more`, `${fmt(left)} weitere`)}</a>` : ''
  }`;
}

const ROLES: Record<Role, [string, string]> = {
  verifier: ['Requests credentials only', 'Fragt nur Nachweise an'],
  issuer: ['Issues attestations only', 'Stellt nur Nachweise aus'],
  both: ['Requests and issues', 'Fragt an und stellt aus'],
  none: ['Nothing declared', 'Nichts angegeben'],
};

export const roleLabel = (role: Role): string => L(...ROLES[role]);

const STATUS: Record<string, [string, string]> = {
  valid: ['valid', 'gültig'],
  revoked: ['revoked', 'widerrufen'],
  expired: ['expired', 'abgelaufen'],
  not_valid_yet: ['not valid yet', 'noch nicht gültig'],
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
export function claimChips(v: Vocabulary, keys: Iterable<string>, highlight?: string | (string | undefined)[]): Html {
  const marked = new Set([highlight].flat());
  const sorted = v.byGroup(new Set(keys));
  return html`<ul class="chips">${sorted.map((k, i) => {
    const on = marked.has(k) || v.partsOf(k)?.some((c) => marked.has(c));
    const gap = i > 0 && v.fieldGroup(k) !== v.fieldGroup(sorted[i - 1]!);
    return html`<li${gap ? html` class="chip-gap"` : ''}><a class="chip${on ? ' chip-on' : ''}" href="${claimHref(k)}" title="${v.claimPath(k)}">${v.claimLabel(k)}</a></li>`;
  })}</ul>`;
}

/** The plain name, followed by the registered path when the two differ. */
export function claimName(v: Vocabulary, key: string): Html {
  return html`${v.claimLabel(key)}${v.hasFieldLabel(key) ? html` <code class="path">${v.claimPath(key)}</code>` : ''}`;
}

export function categoryChips(v: Vocabulary, ids: string[]): Html {
  return html`<ul class="chips">${ids.map((id) => html`<li><a class="chip chip-quiet" href="${route('search', { category: id })}">${v.categoryLabel(id)}</a></li>`)}</ul>`;
}

const FORMAT_LABELS: Record<string, string> = { 'dc+sd-jwt': 'SD-JWT VC', mso_mdoc: 'mdoc' };
export const formatLabel = (f: string) => FORMAT_LABELS[f] ?? f;

/** One intended use: purpose, categories, and the credentials with their fields. */
export function useCard(v: Vocabulary, use: UseView, opts: { showRp?: boolean; highlight?: string | (string | undefined)[] } = {}): Html {
  const purpose = pick(use.purpose);
  return html`<article class="use">
    <header>
      ${opts.showRp ? html`<h4>${rpLink(use.party)}</h4>` : ''}
      <p class="purpose">${purpose || html`<em>${L('No purpose text', 'Kein Zwecktext')}</em>`}</p>
    </header>
    ${categoryChips(v, use.categories)}
    ${use.credentials.map(
      (c) => html`<div class="cred">
        <div class="cred-head"><a href="${familyHref(c.family)}">${v.familyLabel(c.family)}</a>
          <span class="muted">${formatLabel(c.format)} · <code>${c.type}</code></span></div>
        ${c.claims.length > 0 ? claimChips(v, c.claims, opts.highlight) : html`<p class="muted">${L('No fields listed', 'Keine Felder angegeben')}</p>`}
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

/** A subscription and the feed take at most this many types. */
export const MAX_TYPES = 20;

/** What to hear about: one party, the types of a credential, or without both everything. */
export interface About {
  /** Its page here, and its identifier in the feed. */
  party?: { id: string; wrpId: string } | undefined;
  identifier?: string | undefined;
  types?: string[] | undefined;
}

const paramsOf = (pairs: string[][]): string => (pairs.length ? `?${new URLSearchParams(pairs).toString()}` : '');
const typeParams = (name: string, types: string[] = []): string[][] => types.slice(0, MAX_TYPES).map((t) => [name, t]);

export function requestsFeedHref(v: Vocabulary, { party, identifier = party?.wrpId, types }: About = {}): string {
  return `${v.links.requestsFeed}${paramsOf([...(identifier ? [['identifier', identifier]] : []), ...typeParams('credentialMeta', types)])}`;
}

/** Ways to hear about new requests for credentials: the page to subscribe, while that is offered, and the feed. */
export function notifyLinks(v: Vocabulary, label: string, about: About = {}): Html {
  return html`<p class="actions">${
    v.links.subscribe ? html`<a class="button" href="#/notify${paramsOf([...(about.party ? [['party', about.party.id], ['identifier', about.party.wrpId]] : []), ...typeParams('type', about.types)])}">${label}</a> ` : ''
  }<a href="${requestsFeedHref(v, about)}" type="application/atom+xml">${L('Feed of new requests (Atom)', 'Feed neuer Anfragen (Atom)')}</a></p>`;
}

export function notFound(what: string): Html {
  return html`${pageHeader(L('Not found', 'Nicht gefunden'))}<p>${what} ${L('is not in the current register.', 'ist nicht im aktuellen Register.')} <a href="#/">${L('Back to the overview', 'Zurück zur Übersicht')}</a></p>`;
}

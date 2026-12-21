import MiniSearch from 'minisearch';
import { type Analytics, ROLE_LABELS, rolesOf } from '../lib/analytics.ts';
import { CATEGORIES, OTHER_CATEGORY } from '../lib/categories.ts';
import type { RelyingParty } from '../lib/types.ts';
import { type Html, html, pick, plural, route, truncate } from '../ui/dom.ts';
import { pageHeader, rpHref, useCard } from '../ui/parts.ts';

interface Doc {
  id: string;
  name: string;
  legalNames: string;
  description: string;
  purposes: string;
  credentials: string;
  fields: string;
  authority: string;
}

let cached: { a: Analytics; index: MiniSearch<Doc> } | undefined;

function indexFor(a: Analytics): MiniSearch<Doc> {
  if (cached?.a === a) return cached.index;
  const index = new MiniSearch<Doc>({
    fields: ['name', 'legalNames', 'description', 'purposes', 'credentials', 'fields', 'authority'],
    searchOptions: { boost: { name: 3, legalNames: 2, credentials: 1.5 }, prefix: true, fuzzy: 0.2, combineWith: 'AND' },
    tokenize: (s) => s.split(/[\s\-/:.,;()_|"'„“]+/u).filter(Boolean),
  });
  index.addAll(
    a.rps.map((rp) => ({
      id: rp.id,
      name: rp.name,
      legalNames: rp.legalNames.join(' '),
      description: [rp.description.en, rp.description.de].join(' '),
      purposes: rp.uses.map((u) => [u.purpose.en, u.purpose.de].join(' ')).join(' '),
      credentials: [...rp.uses.flatMap((u) => u.credentials), ...rp.provides]
        .map((c) => `${a.familyLabel(c.family)} ${c.type}`)
        .join(' '),
      fields: rp.uses.flatMap((u) => u.credentials.flatMap((c) => c.claims.map((cl) => cl.path))).join(' '),
      authority: rp.authority?.name ?? '',
    })),
  );
  cached = { a, index };
  return index;
}

export interface SearchParams {
  q?: string;
  role?: string;
  sector?: string;
  authority?: string;
  family?: string;
  category?: string;
}

function matchesFilters(rp: RelyingParty, p: SearchParams): boolean {
  const role = rolesOf(rp);
  if (p.role === 'verifier' && !rp.roles.verifier) return false;
  if (p.role === 'issuer' && !rp.roles.issuer) return false;
  if (p.role === 'both' || p.role === 'none') if (role !== p.role) return false;
  if (p.sector === 'public' && !rp.isPublic) return false;
  if (p.sector === 'private' && rp.isPublic) return false;
  if (p.authority && rp.authority?.name !== p.authority) return false;
  if (p.family && !rp.uses.some((u) => u.credentials.some((c) => c.family === p.family)) && !rp.provides.some((x) => x.family === p.family)) return false;
  if (p.category && !rp.uses.some((u) => u.categories.includes(p.category!))) return false;
  return true;
}

function select(name: keyof SearchParams, label: string, value: string | undefined, options: [string, string][]): Html {
  return html`<label class="filter"><span>${label}</span><select name="${name}">
    <option value="">All</option>
    ${options.map(([v, l]) => html`<option value="${v}"${v === value ? html` selected` : ''}>${l}</option>`)}
  </select></label>`;
}

export function searchPage(a: Analytics, p: SearchParams): Html {
  const q = (p.q ?? '').trim();
  const ids = q ? indexFor(a).search(q).map((r) => r.id as string) : a.rps.map((r) => r.id);
  const results = ids.map((id) => a.rp(id)!).filter((rp) => matchesFilters(rp, p));
  const authorities = [...new Set(a.rps.map((r) => r.authority?.name).filter((n): n is string => Boolean(n)))].sort();
  const families = a.familiesByDemand();

  return html`
    ${pageHeader('Search the register', 'Names, service descriptions, purposes in German and English, credential types and field names.')}
    <form class="search card" id="search-form" role="search">
      <label class="search-box"><span class="visually-hidden">Search</span>
        <input type="search" name="q" value="${q}" placeholder="e.g. Führerschein, age_equal_or_over, Sparkasse, AML" autocomplete="off" autofocus>
      </label>
      <div class="filters">
        ${select('role', 'Role', p.role, Object.entries({ verifier: 'Requests credentials', issuer: 'Issues attestations', both: ROLE_LABELS.both, none: ROLE_LABELS.none }))}
        ${select('sector', 'Sector', p.sector, [['public', 'Public sector'], ['private', 'Private']])}
        ${select('family', 'Credential', p.family, families.map((f) => [f.family.id, f.family.label]))}
        ${select('category', 'Purpose', p.category, [...CATEGORIES, OTHER_CATEGORY].map((c) => [c.id, c.label]))}
        ${select('authority', 'Data protection authority', p.authority, authorities.map((n) => [n, n]))}
      </div>
    </form>
    <p class="result-count" role="status">${plural(results.length, 'relying party', 'relying parties')}</p>
    <div class="results">${results.map((rp) => resultCard(a, rp, p, q))}</div>`;
}

function resultCard(a: Analytics, rp: RelyingParty, p: SearchParams, q: string): Html {
  const terms = q.toLowerCase().split(/\s+/).filter((t) => t.length > 1);
  const uses = rp.uses.filter(
    (u) =>
      (!p.family || u.credentials.some((c) => c.family === p.family)) &&
      (!p.category || u.categories.includes(p.category)),
  );
  const shown = terms.length
    ? uses.filter((u) => {
        const hay = JSON.stringify([u.purpose, u.credentials.map((c) => [c.type, c.claims.map((cl) => cl.path)])]).toLowerCase();
        return terms.some((t) => hay.includes(t));
      })
    : uses;
  const role = rolesOf(rp);
  return html`<article class="card result">
    <header>
      <h2><a href="${rpHref(rp.id)}">${rp.name}</a></h2>
      <p class="badges"><span class="badge">${ROLE_LABELS[role]}</span><span class="badge">${rp.isPublic ? 'Public sector' : 'Private'}</span>
        ${rp.provides.length ? html`<span class="badge">Issues ${rp.provides.map((x) => a.familyLabel(x.family)).filter((v, i, arr) => arr.indexOf(v) === i).join(', ')}</span>` : ''}</p>
      ${pick(rp.description) ? html`<p class="muted">${truncate(pick(rp.description), 220)}</p>` : ''}
    </header>
    ${shown.slice(0, 3).map((u) => useCard(a, rp, u))}
    ${shown.length > 3 || uses.length > shown.length
      ? html`<p><a href="${rpHref(rp.id)}">${plural(rp.uses.length, 'intended use')} in total</a></p>`
      : ''}
  </article>`;
}

/** Keeps the URL in step with the form, so every search can be linked. */
export function bindSearch(): void {
  const form = document.querySelector<HTMLFormElement>('#search-form');
  if (!form) return;
  const go = () => {
    const params = Object.fromEntries([...new FormData(form).entries()].map(([k, v]) => [k, String(v)]));
    const target = route('search', params);
    if (location.hash !== target) history.replaceState(null, '', target), window.dispatchEvent(new HashChangeEvent('hashchange'));
  };
  let timer: number | undefined;
  form.addEventListener('input', (e) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') {
      clearTimeout(timer);
      timer = window.setTimeout(go, 200);
    } else go();
  });
  form.addEventListener('submit', (e) => (e.preventDefault(), go()));
}

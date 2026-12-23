import MiniSearch from 'minisearch';
import { type Analytics, rolesOf } from '../lib/analytics.ts';
import { CATEGORIES, OTHER_CATEGORY } from '../lib/categories.ts';
import { CLAIM_PARENTS } from '../lib/fields.ts';
import type { RelyingParty } from '../lib/types.ts';
import { type Html, L, html, pick, plural, route, truncate } from '../ui/dom.ts';
import { catLabel, pageHeader, roleLabel, rpHref, useCard } from '../ui/parts.ts';
import { eventMonths, monthName, partiesChangedIn } from './changes.ts';
import { findingRules, partiesWithFinding } from './quality.ts';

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
      // Both languages, so "Führerschein" and "driving licence" find the same credential.
      credentials: [...rp.uses.flatMap((u) => u.credentials), ...rp.provides]
        .map((c) => `${a.familyLabel(c.family, 'en')} ${a.familyLabel(c.family, 'de')} ${c.type}`)
        .join(' '),
      // Registered paths and the plain names in both languages, so "Postleitzahl" finds address/postal_code.
      fields: rp.uses
        .flatMap((u) => u.credentials.flatMap((c) => c.claims.map((cl) => `${cl.path} ${a.claimLabel(cl.key, 'en')} ${a.claimLabel(cl.key, 'de')}`)))
        .join(' '),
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
  /** A credential family the party asks for in an intended use; `family` also matches parties that issue it. */
  asks?: string;
  /** A credential family the party declares that it issues. */
  issues?: string;
  category?: string;
  /** A month (YYYY-MM) in which the Changes page lists an event of the party. */
  changed?: string;
  /** A data quality rule the party has a finding of. */
  finding?: string;
  /** A field (family|path) the party asks for in an intended use, counted as on the field's page: a whole entry reaches its sub-fields. */
  field?: string;
  /** A second field, asked for in the same intended use as `field`. */
  with?: string;
  /** The exact set of credentials one intended use names, as Analytics.comboOf writes it. */
  combo?: string;
}

/** An intended use meets the filters that are about one use: "Asks for" and "Purpose". The fields and the combination are checked with them where they are set. */
function useMatches(u: RelyingParty['uses'][number], p: SearchParams): boolean {
  return (!p.asks || u.credentials.some((c) => c.family === p.asks)) && (!p.category || u.categories.includes(p.category));
}

function matchesFilters(rp: RelyingParty, p: SearchParams): boolean {
  const role = rolesOf(rp);
  if (p.role === 'verifier' && !rp.roles.verifier) return false;
  if (p.role === 'issuer' && !rp.roles.issuer) return false;
  if (p.role === 'both' || p.role === 'none') if (role !== p.role) return false;
  if (p.role === 'verifier-only' && role !== 'verifier') return false;
  if (p.role === 'issuer-only' && role !== 'issuer') return false;
  if (p.sector === 'public' && !rp.isPublic) return false;
  if (p.sector === 'private' && rp.isPublic) return false;
  if (p.authority && rp.authority?.name !== p.authority) return false;
  if (p.family && !rp.uses.some((u) => u.credentials.some((c) => c.family === p.family)) && !rp.provides.some((x) => x.family === p.family)) return false;
  if (p.issues && !rp.provides.some((x) => x.family === p.issues)) return false;
  // "Asks for" and "Purpose" together must meet in one intended use, as the result cards show it.
  if ((p.asks || p.category) && !rp.uses.some((u) => useMatches(u, p))) return false;
  return true;
}

/** The less common filters, behind the "More filters" toggle. */
const MORE_FILTERS = ['family', 'authority', 'changed', 'finding', 'field', 'with', 'combo'] as const satisfies readonly (keyof SearchParams)[];

function select(name: keyof SearchParams, label: string, value: string | undefined, options: [string, string][]): Html {
  return html`<label class="filter"><span>${label}</span><select name="${name}">
    <option value="">${L('All', 'Alle')}</option>
    ${options.map(([v, l]) => html`<option value="${v}"${v === value ? html` selected` : ''}>${l}</option>`)}
  </select></label>`;
}

export function searchPage(a: Analytics, p: SearchParams): Html {
  const q = (p.q ?? '').trim();
  const ids = q ? indexFor(a).search(q).map((r) => r.id as string) : a.rps.map((r) => r.id);
  const changed = p.changed ? partiesChangedIn(a, p.changed) : undefined;
  const finding = p.finding ? partiesWithFinding(a, p.finding) : undefined;
  // The intended uses that ask for the given fields and combination, all in one use.
  const fields = [p.field, p.with].filter((k): k is string => Boolean(k));
  const requestUses =
    fields.length || p.combo
      ? new Set(a.uses.filter((u) => fields.every((k) => a.reaches(u, k)) && (!p.combo || a.comboOf(u) === p.combo)).map((u) => u.use))
      : undefined;
  const results = ids
    .map((id) => a.rp(id)!)
    .filter(
      (rp) =>
        matchesFilters(rp, p) &&
        (!changed || changed.has(rp.id)) &&
        (!finding || finding.has(rp.id)) &&
        (!requestUses || rp.uses.some((u) => requestUses.has(u) && useMatches(u, p))),
    );
  const authorities = [...new Set(a.rps.map((r) => r.authority?.name).filter((n): n is string => Boolean(n)))].sort();
  const families = a.familiesByDemand();
  // Filters behind the toggle must not narrow the results unseen: it opens with one set and counts them.
  const active = MORE_FILTERS.filter((k) => p[k]).length;

  return html`
    ${pageHeader(
      L('Search the register', 'Register durchsuchen'),
      L(
        'Names, service descriptions, purposes in German and English, credential types and field names.',
        'Namen, Dienstbeschreibungen, Zwecke auf Deutsch und Englisch, Nachweistypen und Feldnamen.',
      ),
    )}
    <form class="search card" id="search-form" role="search">
      <label class="search-box"><span class="visually-hidden">${L('Search', 'Suche')}</span>
        <input type="search" name="q" value="${q}" placeholder="${L('e.g. driving licence, age_equal_or_over, Sparkasse, AML', 'z. B. Führerschein, age_equal_or_over, Sparkasse, Geldwäsche')}" autocomplete="off" enterkeyhint="search">
      </label>
      <div class="filters">
        ${select('role', L('Role', 'Rolle'), p.role, [
          ['verifier', L('Requests credentials', 'Fragt Nachweise an')],
          ['issuer', L('Issues attestations', 'Stellt Nachweise aus')],
          ['verifier-only', roleLabel('verifier')],
          ['issuer-only', roleLabel('issuer')],
          ['both', roleLabel('both')],
          ['none', roleLabel('none')],
        ])}
        ${select('sector', L('Sector', 'Sektor'), p.sector, [['public', L('Public sector', 'Öffentliche Stelle')], ['private', L('Private', 'Privat')]])}
        ${select('asks', L('Asks for', 'Fragt an'), p.asks, families.filter((f) => f.requestedBy.size > 0).map((f) => [f.family.id, a.familyLabel(f.family.id)]))}
        ${select('issues', L('Issues', 'Stellt aus'), p.issues, families.filter((f) => f.providedBy.size > 0).map((f) => [f.family.id, a.familyLabel(f.family.id)]))}
        ${select('category', L('Purpose', 'Zweck'), p.category, [...CATEGORIES, OTHER_CATEGORY].map((c) => [c.id, catLabel(c.id)]))}
      </div>
      <details class="more-filters"${active ? html` open` : ''}>
        <summary>${L('More filters', 'Weitere Filter')}${active ? html` <span class="count">${L(`${active} active`, `${active} aktiv`)}</span>` : ''}</summary>
        <div class="filters">
          ${select('family', L('Credential', 'Nachweis'), p.family, families.map((f) => [f.family.id, a.familyLabel(f.family.id)]))}
          ${select('authority', L('Data protection authority', 'Datenschutzaufsicht'), p.authority, authorities.map((n) => [n, n]))}
          ${select('changed', L('Changed in', 'Geändert im'), p.changed, eventMonths(a).map((ym) => [ym, monthName(ym)]))}
          ${select('finding', L('Data quality', 'Datenqualität'), p.finding, findingRules(a))}
          ${select('field', L('Asks for the field', 'Fragt das Feld an'), p.field, fieldOptions(a, p.field))}
          ${select('with', L('Together with the field', 'Zusammen mit dem Feld'), p.with, fieldOptions(a, p.with))}
          ${select('combo', L('Credentials in one intended use', 'Nachweise in einer Verwendung'), p.combo, comboOptions(a))}
        </div>
      </details>
    </form>
    <p class="result-count" role="status">${plural(results.length, L('relying party', 'vertrauender Beteiligter'), L('relying parties', 'vertrauende Beteiligte'))}</p>
    <div class="results">${results.map((rp) => resultCard(a, rp, p, q, requestUses))}</div>`;
}

/** Every field some intended use asks for, whole entries included, as "Credential: field". */
function fieldOptions(a: Analytics, current?: string): [string, string][] {
  const keys = new Set<string>();
  for (const f of a.familiesByDemand()) {
    if (f.requestedBy.size === 0) continue;
    for (const s of a.claimStats(f.family.id)) keys.add(s.key);
    for (const whole of Object.keys(CLAIM_PARENTS[f.family.id] ?? {})) {
      const key = `${f.family.id}|${whole}`;
      if (a.usesOfClaim(key).length) keys.add(key);
    }
  }
  if (current) keys.add(current);
  return [...keys].map((k): [string, string] => [k, `${a.familyLabel(a.claimFamily(k))}: ${a.claimLabel(k)}`]);
}

/** The sets of two or more credentials that some intended use names together. */
function comboOptions(a: Analytics): [string, string][] {
  const combos = new Map(a.uses.filter((u) => u.families.size > 1).map((u) => [a.comboOf(u), [...u.families].sort()]));
  return [...combos].map(([id, ids]): [string, string] => [id, ids.map((f) => a.familyLabel(f)).join(' + ')]);
}

function resultCard(a: Analytics, rp: RelyingParty, p: SearchParams, q: string, requestUses?: Set<RelyingParty['uses'][number]>): Html {
  const terms = q.toLowerCase().split(/\s+/).filter((t) => t.length > 1);
  const uses = rp.uses.filter(
    (u) =>
      (!p.family || u.credentials.some((c) => c.family === p.family)) &&
      (!p.asks || u.credentials.some((c) => c.family === p.asks)) &&
      (!p.category || u.categories.includes(p.category)) &&
      (!requestUses || requestUses.has(u)),
  );
  const shown = terms.length
    ? uses.filter((u) => {
        const hay = JSON.stringify([
          u.purpose,
          u.credentials.map((c) => [c.type, a.familyLabel(c.family, 'en'), a.familyLabel(c.family, 'de'), c.claims.map((cl) => [cl.path, a.claimLabel(cl.key, 'en'), a.claimLabel(cl.key, 'de')])]),
        ]).toLowerCase();
        return terms.some((t) => hay.includes(t));
      })
    : uses;
  // Uses that ask for exactly the same credentials and fields are shown once.
  const bySignature = new Map<string, typeof shown>();
  for (const u of shown) {
    const sig = u.credentials.map((c) => `${c.family} ${c.claims.map((cl) => cl.key).sort().join(',')}`).sort().join(' | ');
    bySignature.set(sig, [...(bySignature.get(sig) ?? []), u]);
  }
  const groups = [...bySignature.values()];
  const issued = [...new Set(rp.provides.map((x) => a.familyLabel(x.family)))];
  return html`<article class="card result">
    <header>
      <h2><a href="${rpHref(rp.id)}">${rp.name}</a></h2>
      <p class="badges"><span class="badge">${roleLabel(rolesOf(rp))}</span><span class="badge">${rp.isPublic ? L('Public sector', 'Öffentliche Stelle') : L('Private', 'Privat')}</span>
        ${issued.length ? html`<span class="badge">${L('Issues', 'Stellt aus:')} ${issued.join(', ')}</span>` : ''}</p>
      ${pick(rp.description) ? html`<p class="muted">${truncate(pick(rp.description), 220)}</p>` : ''}
    </header>
    ${groups.slice(0, 3).map(
      (g) => html`<div>${useCard(a, rp, g[0]!, { highlight: [p.field, p.with] })}${
        g.length > 1
          ? html`<p class="muted small same-request">${L(
              `Registered ${g.length} times with the same credentials and fields. Other purposes:`,
              `${g.length}-mal mit denselben Nachweisen und Feldern registriert. Weitere Zwecke:`,
            )} ${g.slice(1).map((u, i) => html`${i ? '; ' : ''}“${truncate(pick(u.purpose), 90)}”`)}</p>`
          : ''
      }</div>`,
    )}
    ${groups.length > 3 || uses.length > shown.length
      ? html`<p><a href="${rpHref(rp.id)}">${L(`${rp.uses.length} intended uses in total`, `${rp.uses.length} beabsichtigte Verwendungen insgesamt`)}</a></p>`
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
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    go();
    // On phones, close the keyboard so the results can be seen.
    (document.activeElement as HTMLElement | null)?.blur();
  });
}

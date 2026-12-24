import type { Received } from '../lib/api.ts';
import type { Page, SearchFilters, SearchHit, SearchOptions } from '../lib/contract.ts';
import { SEARCH_FILTERS } from '../lib/api-common.ts';
import type { Vocabulary } from '../lib/vocabulary.ts';
import { type Html, L, fmt, html, pick, plural, route, truncate } from '../ui/dom.ts';
import { type MoreList, moreButton } from '../ui/more.ts';
import { pageHeader, roleLabel, rpHref, useCard } from '../ui/parts.ts';
import { monthName } from './changes.ts';
import type { PageModule } from './page.ts';

/** The less common filters, behind the "More filters" toggle. */
const MORE_FILTERS = ['family', 'authority', 'changed', 'finding', 'field', 'with', 'combo'] as const satisfies readonly (keyof SearchFilters)[];

function select(name: keyof SearchFilters, label: string, value: string | undefined, options: [string, string][]): Html {
  return html`<label class="filter"><span>${label}</span><select name="${name}">
    <option value="">${L('All', 'Alle')}</option>
    ${options.map(([v, l]) => html`<option value="${v}"${v === value ? html` selected` : ''}>${l}</option>`)}
  </select></label>`;
}

type Answers = [Received<Page<SearchHit>>, Received<SearchOptions>];

function page(v: Vocabulary, [{ data: results, meta }, { data: options }]: Answers, p: SearchFilters): Html {
  const { families } = options;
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
        <input type="search" name="q" value="${(p.q ?? '').trim()}" placeholder="${L('e.g. driving licence, age_equal_or_over, Sparkasse, AML', 'z. B. Führerschein, age_equal_or_over, Sparkasse, Geldwäsche')}" autocomplete="off" enterkeyhint="search">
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
        ${select('asks', L('Asks for', 'Fragt an'), p.asks, families.filter((f) => f.requestedBy > 0).map((f) => [f.id, v.familyLabel(f.id)]))}
        ${select('issues', L('Issues', 'Stellt aus'), p.issues, families.filter((f) => f.providedBy > 0).map((f) => [f.id, v.familyLabel(f.id)]))}
        ${select('category', L('Purpose', 'Zweck'), p.category, v.categories.map((c) => [c.id, v.categoryLabel(c.id)]))}
      </div>
      <details class="more-filters"${active ? html` open` : ''}>
        <summary>${L('More filters', 'Weitere Filter')}${active ? html` <span class="count">${L(`${active} active`, `${active} aktiv`)}</span>` : ''}</summary>
        <div class="filters">
          ${select('family', L('Credential', 'Nachweis'), p.family, families.map((f) => [f.id, v.familyLabel(f.id)]))}
          ${select('authority', L('Data protection authority', 'Datenschutzaufsicht'), p.authority, options.authorities.map((n) => [n, n]))}
          ${select('changed', L('Changed in', 'Geändert im'), p.changed, options.months.map((ym) => [ym, monthName(ym)]))}
          ${select('finding', L('Data quality', 'Datenqualität'), p.finding, options.findings.map((r) => [r, v.ruleLabel(r)]))}
          ${select('field', L('Asks for the field', 'Fragt das Feld an'), p.field, fieldOptions(v, options.fields, p.field))}
          ${select('with', L('Together with the field', 'Zusammen mit dem Feld'), p.with, fieldOptions(v, options.fields, p.with))}
          ${select('combo', L('Credentials in one intended use', 'Nachweise in einer Verwendung'), p.combo, options.combos.map((c) => [c.id, c.families.map((f) => v.familyLabel(f)).join(' + ')]))}
        </div>
      </details>
    </form>
    <div class="result-head"><p class="result-count" role="status">${plural(results.total, L('relying party', 'vertrauender Beteiligter'), L('relying parties', 'vertrauende Beteiligte'))}</p>${results.total ? html`<a href="${csvHref(v, p)}">${L('Download as a table (CSV)', 'Als Tabelle herunterladen (CSV)')}</a>` : ''}</div>
    <div class="results">${results.items.map((hit) => resultCard(v, hit, p))}</div>${moreButton('hits', results, meta.state)}`;
}

/** All results as a file, one line per intended use. It comes from the mirror itself. */
function csvHref(v: Vocabulary, p: SearchFilters): string {
  const filters = SEARCH_FILTERS.flatMap((k): [string, string][] => (p[k]?.trim() ? [[k, p[k]!.trim()]] : []));
  return `${v.links.searchCsv}?${new URLSearchParams([...filters, ['lang', v.lang]]).toString()}`;
}

/** The fields as "Credential: field". The one in the address is a choice even when no intended use asks for it any more. */
function fieldOptions(v: Vocabulary, keys: string[], current?: string): [string, string][] {
  return [...new Set(current ? [...keys, current] : keys)].map((k): [string, string] => [k, `${v.familyLabel(v.claimFamily(k))}: ${v.claimLabel(k)}`]);
}

function resultCard(v: Vocabulary, rp: SearchHit, p: SearchFilters): Html {
  const issued = [...new Set(rp.issues.map((f) => v.familyLabel(f)))];
  return html`<article class="card result">
    <header>
      <h2><a href="${rpHref(rp.id)}">${rp.name}</a></h2>
      <p class="badges"><span class="badge">${roleLabel(rp.role)}</span><span class="badge">${rp.isPublic ? L('Public sector', 'Öffentliche Stelle') : L('Private', 'Privat')}</span>
        ${issued.length ? html`<span class="badge">${L('Issues', 'Stellt aus:')} ${issued.join(', ')}</span>` : ''}</p>
      ${pick(rp.description) ? html`<p class="muted">${truncate(pick(rp.description), 220)}</p>` : ''}
    </header>
    ${rp.groups.map((g) => {
      const left = g.size - 1 - g.otherPurposes.length;
      return html`<div>${useCard(v, g.use, { highlight: [p.field, p.with] })}${
        g.size > 1
          ? html`<p class="muted small same-request">${L(
              `Registered ${g.size} times with the same credentials and fields. Other purposes:`,
              `${g.size}-mal mit denselben Nachweisen und Feldern registriert. Weitere Zwecke:`,
            )} ${g.otherPurposes.map((purpose, i) => html`${i ? '; ' : ''}“${truncate(pick(purpose), 90)}”`)}${
              left > 0 ? html` ${L('and', 'und')} <a href="${rpHref(rp.id)}">${L(`${fmt(left)} more`, `${fmt(left)} weitere`)}</a>` : ''
            }</p>`
          : ''
      }</div>`;
    })}
    ${rp.more
      ? html`<p><a href="${rpHref(rp.id)}">${L(`${rp.totalUses} intended uses in total`, `${rp.totalUses} beabsichtigte Verwendungen insgesamt`)}</a></p>`
      : ''}
  </article>`;
}

const hits: MoreList<SearchHit> = {
  load: (api, { params }, _arg, slice) => api.search(params, slice),
  items: (v, items, { params }) => html`${items.map((hit) => resultCard(v, hit, params))}`,
};

export const searchPage: PageModule<Answers> = {
  section: 'search',
  load: (api, { params }) => Promise.all([api.search(params), api.searchOptions()]),
  title: () => L('Search', 'Suche'),
  lists: { hits },
  render: (v, answers, { params }) => page(v, answers, params),
};

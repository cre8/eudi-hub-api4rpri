import type { Analytics } from '../lib/analytics.ts';
import { CATEGORIES, OTHER_CATEGORY } from '../lib/categories.ts';
import { dataTable, figure, hbar, statTiles } from '../ui/charts.ts';
import { type Html, fmt, html, pct, pick, route } from '../ui/dom.ts';
import { claimChips, claimHref, familyHref, formatLabel, notFound, pageHeader, rpLink } from '../ui/parts.ts';

export function credentialsPage(a: Analytics): Html {
  const families = a.familiesByDemand();
  const formatsOf = (id: string) => [...new Set([...a.families.get(id)!.types.values()].flatMap((t) => [...t.formats]))].map(formatLabel);
  return html`
    ${pageHeader('Credentials', 'Every kind of credential in the register: who asks for it and who declares that they issue it. Different types and spellings of the same credential are grouped; the data quality page lists the grouping.')}
    <section class="card">${dataTable({
      head: ['Credential', 'Requested by parties', 'In intended uses', 'Issued by parties', 'Formats', 'Types'],
      rows: families.map((f) => [
        html`<a href="${familyHref(f.family.id)}">${f.family.label}</a>`,
        f.requestedBy.size,
        f.uses,
        f.providedBy.size,
        formatsOf(f.family.id).join(', '),
        f.types.size,
      ]),
    })}</section>`;
}

export function credentialPage(a: Analytics, id: string): Html {
  const stats = a.families.get(id);
  if (!stats) return notFound('This credential');
  const { family } = stats;
  const uses = a.usesOfFamily(id);
  const claims = a.claimStats(id);
  const others = a
    .familiesByDemand()
    .filter((f) => f.family.id !== id)
    .map((f) => ({ f, n: a.together(id, f.family.id, 'family') }))
    .filter((x) => x.n > 0);
  const byCategory = [...CATEGORIES, OTHER_CATEGORY]
    .map((c) => ({ c, uses: uses.filter((u) => u.use.categories.includes(c.id)) }))
    .filter((x) => x.uses.length > 0)
    .sort((x, y) => y.uses.length - x.uses.length);
  const providers = [...stats.providedBy].map((rid) => a.rp(rid)!);

  return html`
    ${pageHeader(family.label, family.description)}
    ${statTiles([
      { label: 'Requested by', value: stats.requestedBy.size, note: 'relying parties', href: route('search', { family: id, role: 'verifier' }) },
      { label: 'Intended uses', value: stats.uses },
      { label: 'Issued by', value: stats.providedBy.size, note: 'registered parties' },
    ])}
    <section class="card">
      <h2>Types</h2>
      ${dataTable({
        head: ['Type', 'Formats', 'Requested', 'Issued'],
        rows: [...stats.types.entries()].map(([t, s]) => [html`<code>${t}</code>`, [...s.formats].map(formatLabel).join(', '), s.requested, s.provided]),
      })}
      ${providers.length ? html`<p>Issued by ${providers.map((p, i) => html`${i ? ', ' : ''}${rpLink(p)}`)}.</p>` : html`<p class="muted">No registered party declares that it issues this credential.</p>`}
    </section>
    ${uses.length === 0
      ? ''
      : html`<div class="grid-2">
          ${figure(
            'Requested fields',
            `Relying parties asking for each field of the ${family.label}`,
            hbar(
              claims.slice(0, 25).map((c) => ({
                label: c.path,
                value: c.rps.size,
                href: claimHref(c.key),
                tip: `${c.path}: ${fmt(c.rps.size)} of ${fmt(stats.requestedBy.size)} parties, ${fmt(c.uses)} intended uses`,
              })),
              { max: stats.requestedBy.size },
            ),
            { head: ['Field', 'Parties', 'Intended uses'], rows: claims.map((c) => [c.path, c.rps.size, c.uses]) },
          )}
          ${figure(
            'Requested in the same intended use',
            'Other credentials named next to this one. The register cannot say whether they are needed together or are alternatives.',
            hbar(
              others.map((x) => ({
                label: x.f.family.label,
                value: x.n,
                href: familyHref(x.f.family.id),
                tip: `${x.f.family.label}: in ${fmt(x.n)} of ${fmt(uses.length)} intended uses (${pct(x.n / uses.length)})`,
              })),
              { max: uses.length },
            ),
            { head: ['Credential', 'Intended uses'], rows: others.map((x) => [x.f.family.label, x.n]) },
          )}
        </div>
        <section>
          <h2>Purposes</h2>
          <p class="muted">Grouped by keyword. A purpose that fits several groups is shown in each.</p>
          ${byCategory.map(
            ({ c, uses: list }) => html`<details class="card purpose-group" open>
              <summary><h3>${c.label} <span class="count">${list.length}</span></h3></summary>
              <ul class="purpose-list">${list.map(
                (u) => html`<li>
                  <p><strong>${rpLink(u.rp)}</strong>: ${pick(u.use.purpose)}</p>
                  ${claimChips(a, u.use.credentials.filter((cr) => cr.family === id).flatMap((cr) => cr.claims.map((cl) => cl.key)))}
                </li>`,
              )}</ul>
            </details>`,
          )}
        </section>`}`;
}

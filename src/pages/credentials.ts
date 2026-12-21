import type { Analytics } from '../lib/analytics.ts';
import { CATEGORIES, OTHER_CATEGORY } from '../lib/categories.ts';
import { dataTable, figure, hbar, statTiles } from '../ui/charts.ts';
import { type Html, L, fmt, html, pct, pick, route } from '../ui/dom.ts';
import { catLabel, claimChips, claimHref, familyHref, formatLabel, notFound, pageHeader, rpLink } from '../ui/parts.ts';

export function credentialsPage(a: Analytics): Html {
  const families = a.familiesByDemand();
  const formatsOf = (id: string) => [...new Set([...a.families.get(id)!.types.values()].flatMap((t) => [...t.formats]))].map(formatLabel);
  return html`
    ${pageHeader(
      L('Credentials', 'Nachweise'),
      L(
        'Every kind of credential in the register: who asks for it and who declares that they issue it. Different types and spellings of the same credential are grouped; the data quality page lists the grouping.',
        'Jede Art von Nachweis im Register: wer sie anfragt und wer angibt, sie auszustellen. Verschiedene Typen und Schreibweisen desselben Nachweises sind zusammengefasst; die Seite Datenqualität zeigt die Zuordnung.',
      ),
    )}
    <section class="card">${dataTable({
      head: [
        L('Credential', 'Nachweis'),
        L('Requested by parties', 'Angefragt von Beteiligten'),
        L('In intended uses', 'In beabsichtigten Verwendungen'),
        L('Issued by parties', 'Ausgestellt von Beteiligten'),
        L('Formats', 'Formate'),
        L('Types', 'Typen'),
      ],
      rows: families.map((f) => [
        html`<a href="${familyHref(f.family.id)}">${a.familyLabel(f.family.id)}</a>`,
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
  if (!stats) return notFound(L('This credential', 'Dieser Nachweis'));
  const label = a.familyLabel(id);
  const uses = a.usesOfFamily(id);
  const claims = a.claimStats(id);
  const others = a
    .familiesByDemand()
    .filter((f) => f.family.id !== id)
    .map((f) => ({ id: f.family.id, label: a.familyLabel(f.family.id), n: a.together(id, f.family.id, 'family') }))
    .filter((x) => x.n > 0);
  const byCategory = [...CATEGORIES, OTHER_CATEGORY]
    .map((c) => ({ id: c.id, uses: uses.filter((u) => u.use.categories.includes(c.id)) }))
    .filter((x) => x.uses.length > 0)
    .sort((x, y) => y.uses.length - x.uses.length);
  const providers = [...stats.providedBy].map((rid) => a.rp(rid)!);

  return html`
    ${pageHeader(label, a.familyDescription(id))}
    ${statTiles([
      { label: L('Requested by', 'Angefragt von'), value: stats.requestedBy.size, note: L('relying parties', 'vertrauenden Beteiligten'), href: route('search', { family: id, role: 'verifier' }) },
      { label: L('Intended uses', 'Beabsichtigte Verwendungen'), value: stats.uses },
      { label: L('Issued by', 'Ausgestellt von'), value: stats.providedBy.size, note: L('registered parties', 'registrierten Beteiligten') },
    ])}
    <section class="card">
      <h2>${L('Types', 'Typen')}</h2>
      ${dataTable({
        head: [L('Type', 'Typ'), L('Formats', 'Formate'), L('Requested', 'Angefragt'), L('Issued', 'Ausgestellt')],
        rows: [...stats.types.entries()].map(([t, s]) => [html`<code>${t}</code>`, [...s.formats].map(formatLabel).join(', '), s.requested, s.provided]),
      })}
      ${providers.length
        ? html`<p>${L('Issued by', 'Ausgestellt von')} ${providers.map((p, i) => html`${i ? ', ' : ''}${rpLink(p)}`)}.</p>`
        : html`<p class="muted">${L('No registered party declares that it issues this credential.', 'Kein registrierter Beteiligter gibt an, diesen Nachweis auszustellen.')}</p>`}
    </section>
    ${uses.length === 0
      ? ''
      : html`<div class="grid-2">
          ${figure(
            L('Requested fields', 'Angefragte Felder'),
            L(`Relying parties asking for each field of the ${label}`, `Vertrauende Beteiligte, die das jeweilige Feld des Nachweises „${label}“ anfragen`),
            hbar(
              claims.slice(0, 25).map((c) => ({
                label: c.path,
                value: c.rps.size,
                href: claimHref(c.key),
                tip: L(
                  `${c.path}: ${fmt(c.rps.size)} of ${fmt(stats.requestedBy.size)} parties, ${fmt(c.uses)} intended uses`,
                  `${c.path}: ${fmt(c.rps.size)} von ${fmt(stats.requestedBy.size)} Beteiligten, ${fmt(c.uses)} beabsichtigte Verwendungen`,
                ),
              })),
              { max: stats.requestedBy.size },
            ),
            {
              head: [L('Field', 'Feld'), L('Parties', 'Beteiligte'), L('Intended uses', 'Beabsichtigte Verwendungen')],
              rows: claims.map((c) => [c.path, c.rps.size, c.uses]),
            },
          )}
          ${figure(
            L('Requested in the same intended use', 'In derselben beabsichtigten Verwendung angefragt'),
            L(
              'Other credentials named next to this one. The register cannot say whether they are needed together or are alternatives.',
              'Andere Nachweise, die daneben genannt sind. Das Register kann nicht ausdrücken, ob sie zusammen nötig sind oder Alternativen.',
            ),
            hbar(
              others.map((x) => ({
                label: x.label,
                value: x.n,
                href: familyHref(x.id),
                tip: L(
                  `${x.label}: in ${fmt(x.n)} of ${fmt(uses.length)} intended uses (${pct(x.n / uses.length)})`,
                  `${x.label}: in ${fmt(x.n)} von ${fmt(uses.length)} beabsichtigten Verwendungen (${pct(x.n / uses.length)})`,
                ),
              })),
              { max: uses.length },
            ),
            { head: [L('Credential', 'Nachweis'), L('Intended uses', 'Beabsichtigte Verwendungen')], rows: others.map((x) => [x.label, x.n]) },
          )}
        </div>
        <section class="card">
          <h2>${L('Purposes', 'Zwecke')}</h2>
          <p class="muted">${L(
            'Grouped by keyword. A purpose that fits several groups is shown in each.',
            'Nach Stichwörtern gruppiert. Ein Zweck, der zu mehreren Gruppen passt, steht in jeder.',
          )}</p>
          ${byCategory.map(
            ({ id: cat, uses: list }) => html`<details class="card purpose-group" open>
              <summary><h3>${catLabel(cat)} <span class="count">${list.length}</span></h3></summary>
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

import type { Analytics } from '../lib/analytics.ts';
import { QUALITY_RULES } from '../lib/quality.ts';
import { dataTable } from '../ui/charts.ts';
import { type Html, L, LH, html, preferredLang } from '../ui/dom.ts';
import { familyHref, pageHeader, rpHref } from '../ui/parts.ts';

export function qualityPage(a: Analytics): Html {
  const { quality, families, claimAliases } = a.register;
  const lang = preferredLang();
  const rules = Object.keys(QUALITY_RULES).filter((r) => quality.some((q) => q.rule === r));
  const ruleLabel = (r: string) => QUALITY_RULES[r]![lang];
  return html`
    ${pageHeader(
      L('Data quality', 'Datenqualität'),
      L(
        'What had to be cleaned or interpreted to compare the entries, and entries that look incomplete. Useful as feedback to the registering parties and the hub.',
        'Was bereinigt oder ausgelegt werden musste, um die Einträge zu vergleichen, und Einträge, die unvollständig wirken. Nützlich als Rückmeldung an die Registrierenden und den Hub.',
      ),
    )}
    <nav class="card toc" aria-label="${L('Findings', 'Befunde')}"><ul>${rules.map(
      (r) => html`<li><a href="#rule-${r}" data-anchor>${ruleLabel(r)}</a> <span class="count">${quality.filter((q) => q.rule === r).length}</span></li>`,
    )}</ul></nav>
    ${rules.map(
      (r) => html`<section class="card" id="rule-${r}">
        <h2>${ruleLabel(r)} <span class="count">${quality.filter((q) => q.rule === r).length}</span></h2>
        ${dataTable({
          head: [L('Party', 'Beteiligter'), L('Finding', 'Befund')],
          rows: quality
            .filter((q) => q.rule === r)
            .map((q) => [html`<a href="${rpHref(q.rpId)}">${q.rpName}</a>`, q.detail ? html`<code class="wrap">${q.detail}</code>` : '–']),
        })}
      </section>`,
    )}
    <section class="card">
      <h2>${L('How types are grouped', 'Wie Typen zusammengefasst werden')}</h2>
      ${dataTable({
        head: [L('Credential', 'Nachweis'), L('Types', 'Typen')],
        rows: families.map((f) => [html`<a href="${familyHref(f.id)}">${a.familyLabel(f.id)}</a>`, html`${f.types.map((t) => html`<code>${t}</code><br>`)}`]),
      })}
    </section>
    <section class="card">
      <h2>${L('How field names are mapped', 'Wie Feldnamen abgebildet werden')}</h2>
      <p class="sub">${LH(
        html`mdoc and older field names are counted under the SD-JWT name. mdoc namespaces are dropped from the path. <code>age_over_NN</code> counts as <code>age_equal_or_over/NN</code>.`,
        html`mdoc- und ältere Feldnamen zählen unter dem SD-JWT-Namen. mdoc-Namensräume werden aus dem Pfad entfernt. <code>age_over_NN</code> zählt als <code>age_equal_or_over/NN</code>.`,
      )}</p>
      ${dataTable({
        head: [L('Credential', 'Nachweis'), L('Registered name', 'Registrierter Name'), L('Counted as', 'Zählt als')],
        rows: Object.entries(claimAliases).map(([from, to]) => {
          const [family, name] = from.split('|');
          return [a.familyLabel(family!), html`<code>${name}</code>`, html`<code>${to}</code>`];
        }),
      })}
    </section>`;
}

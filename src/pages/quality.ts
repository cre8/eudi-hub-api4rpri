import type { Analytics } from '../lib/analytics.ts';
import { QUALITY_RULES } from '../lib/quality.ts';
import { dataTable } from '../ui/charts.ts';
import { type Html, html } from '../ui/dom.ts';
import { familyHref, pageHeader, rpHref } from '../ui/parts.ts';

export function qualityPage(a: Analytics): Html {
  const { quality, families, claimAliases } = a.register;
  const rules = Object.keys(QUALITY_RULES).filter((r) => quality.some((q) => q.rule === r));
  return html`
    ${pageHeader('Data quality', 'What had to be cleaned or interpreted to compare the entries, and entries that look incomplete. Useful as feedback to the registering parties and the hub.')}
    <nav class="card toc"><ul>${rules.map((r) => html`<li><a href="#rule-${r}" data-anchor>${QUALITY_RULES[r]}</a> <span class="count">${quality.filter((q) => q.rule === r).length}</span></li>`)}</ul></nav>
    ${rules.map(
      (r) => html`<section class="card" id="rule-${r}">
        <h2>${QUALITY_RULES[r]} <span class="count">${quality.filter((q) => q.rule === r).length}</span></h2>
        ${dataTable({
          head: ['Party', 'Finding'],
          rows: quality.filter((q) => q.rule === r).map((q) => [html`<a href="${rpHref(q.rpId)}">${q.rpName}</a>`, html`<code class="wrap">${q.detail}</code>`]),
        })}
      </section>`,
    )}
    <section class="card">
      <h2>How types are grouped</h2>
      ${dataTable({
        head: ['Credential', 'Types'],
        rows: families.map((f) => [html`<a href="${familyHref(f.id)}">${f.label}</a>`, html`${f.types.map((t) => html`<code>${t}</code><br>`)}`]),
      })}
    </section>
    <section class="card">
      <h2>How field names are mapped</h2>
      <p class="sub">mdoc and older field names are counted under the SD-JWT name. mdoc namespaces are dropped from the path. <code>age_over_NN</code> counts as <code>age_equal_or_over/NN</code>.</p>
      ${dataTable({
        head: ['Credential', 'Registered name', 'Counted as'],
        rows: Object.entries(claimAliases).map(([from, to]) => {
          const [family, name] = from.split('|');
          return [a.familyLabel(family!), html`<code>${name}</code>`, html`<code>${to}</code>`];
        }),
      })}
    </section>`;
}

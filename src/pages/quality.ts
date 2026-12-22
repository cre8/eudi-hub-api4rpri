import type { Analytics } from '../lib/analytics.ts';
import { CLAIM_PARENTS } from '../lib/fields.ts';
import { QUALITY_RULES } from '../lib/quality.ts';
import { dataTable } from '../ui/charts.ts';
import { type Html, L, LH, html, plural, preferredLang, route } from '../ui/dom.ts';
import { familyHref, pageHeader, rpHref } from '../ui/parts.ts';

/** The parties in the register with a finding of the rule: what the search's "Data quality" filter lists. */
export function partiesWithFinding(a: Analytics, rule: string): Set<string> {
  return new Set(a.register.quality.filter((q) => q.rule === rule && a.rp(q.rpId)).map((q) => q.rpId));
}

/** The rules with findings, as [id, label] in the order of QUALITY_RULES. */
export const findingRules = (a: Analytics): [string, string][] =>
  Object.keys(QUALITY_RULES)
    .filter((r) => a.register.quality.some((q) => q.rule === r))
    .map((r) => [r, QUALITY_RULES[r]![preferredLang()]]);

export function qualityPage(a: Analytics): Html {
  const { quality, families, claimAliases } = a.register;
  const lang = preferredLang();
  const rules = Object.keys(QUALITY_RULES).filter((r) => quality.some((q) => q.rule === r));
  const ruleLabel = (r: string) => QUALITY_RULES[r]![lang];
  // The numbers count findings; a party can have several of one kind. The search lists the parties.
  const parties = (r: string) => {
    const size = partiesWithFinding(a, r).size;
    return size ? html` <a class="head-parties" href="${route('search', { finding: r })}">${plural(size, L('organisation', 'Organisation'), L('organisations', 'Organisationen'))}</a>` : '';
  };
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
        <h2>${ruleLabel(r)} <span class="count">${quality.filter((q) => q.rule === r).length}</span>${parties(r)}</h2>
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
    </section>
    <section class="card" id="counting">
      <h2>${L('How fields are counted', 'Wie Felder gezählt werden')}</h2>
      <p class="sub">${LH(
        html`A request for a whole entry reaches every field in it, so it counts under each of them and not as one field. Several age thresholds of one credential (<code>age_equal_or_over/16</code>, <code>/18</code>, …) count as one field in the number of fields per intended use: each answers yes or no. Statistics count parties, not intended uses, wherever a party that registers the same request several times would otherwise weigh more.`,
        html`Eine Anfrage nach einem ganzen Eintrag erreicht jedes Feld darin; sie zählt daher bei jedem davon und nicht als ein Feld. Mehrere Altersgrenzen eines Nachweises (<code>age_equal_or_over/16</code>, <code>/18</code>, …) zählen bei der Zahl der Felder je Verwendung als ein Feld: Jede beantwortet nur ja oder nein. Statistiken zählen Beteiligte statt beabsichtigter Verwendungen, wo ein Beteiligter mit mehrfach registrierter gleicher Anfrage sonst stärker ins Gewicht fiele.`,
      )}</p>
      ${dataTable({
        head: [L('Credential', 'Nachweis'), L('Whole entry', 'Ganzer Eintrag'), L('Counted as', 'Zählt als')],
        rows: Object.entries(CLAIM_PARENTS).flatMap(([family, parents]) =>
          Object.entries(parents).map(([parent, parts]) => [
            a.familyLabel(family),
            html`<code>${parent}</code>`,
            html`${parts.map((c, i) => html`${i ? ', ' : ''}<code>${parent}/${c}</code>`)}`,
          ]),
        ),
      })}
    </section>`;
}

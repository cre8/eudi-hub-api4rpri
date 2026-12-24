import type { Received } from '../lib/api.ts';
import type { Finding, Quality } from '../lib/contract.ts';
import { dataTable, tableRows } from '../ui/charts.ts';
import { type Html, L, LH, html, plural, route } from '../ui/dom.ts';
import { type MoreList, moreButton } from '../ui/more.ts';
import { familyHref, pageHeader, rpHref } from '../ui/parts.ts';
import type { PageModule } from './page.ts';

const findingRow = (f: Finding) => [html`<a href="${rpHref(f.party.id)}">${f.party.name}</a>`, f.detail ? html`<code class="wrap">${f.detail}</code>` : '–'];

/** The rest of a rule's findings; the button is called `findings:<rule>`. */
const findings: MoreList<Finding> = {
  load: (api, _at, rule, slice) => api.findings(rule, slice),
  items: (_v, items) => tableRows(items.map(findingRow)),
};

export const qualityPage: PageModule<Received<Quality>> = {
  section: 'quality',
  load: (api) => api.quality(),
  title: () => L('Data quality', 'Datenqualität'),
  lists: { findings },
  render(v, { data: { rules }, meta }): Html {
    // The numbers count findings; a party can have several of one kind. The search lists the parties.
    const parties = (rule: string, size: number) =>
      size ? html` <a class="head-parties" href="${route('search', { finding: rule })}">${plural(size, L('organisation', 'Organisation'), L('organisations', 'Organisationen'))}</a>` : '';
    return html`
      ${pageHeader(
        L('Data quality', 'Datenqualität'),
        L(
          'What had to be cleaned or interpreted to compare the entries, and entries that look incomplete. Useful as feedback to the registering parties and the hub.',
          'Was bereinigt oder ausgelegt werden musste, um die Einträge zu vergleichen, und Einträge, die unvollständig wirken. Nützlich als Rückmeldung an die Registrierenden und den Hub.',
        ),
      )}
      <nav class="card toc" aria-label="${L('Findings', 'Befunde')}"><ul>${rules.map(
        (r) => html`<li><a href="#rule-${r.rule}" data-anchor>${v.ruleLabel(r.rule)}</a> <span class="count">${r.findings.total}</span></li>`,
      )}</ul></nav>
      ${rules.map(
        (r) => html`<section class="card" id="rule-${r.rule}">
          <h2>${v.ruleLabel(r.rule)} <span class="count">${r.findings.total}</span>${parties(r.rule, r.parties)}</h2>
          ${dataTable({
            head: [L('Party', 'Beteiligter'), L('Finding', 'Befund')],
            rows: r.findings.items.map(findingRow),
          })}${moreButton(`findings:${r.rule}`, r.findings, meta.state)}
        </section>`,
      )}
      <section class="card">
        <h2>${L('How types are grouped', 'Wie Typen zusammengefasst werden')}</h2>
        ${dataTable({
          head: [L('Credential', 'Nachweis'), L('Types', 'Typen')],
          rows: v.families.map((f) => [html`<a href="${familyHref(f.id)}">${v.familyLabel(f.id)}</a>`, html`${f.types.map((t) => html`<code>${t}</code><br>`)}`]),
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
          rows: Object.entries(v.claimAliases).map(([from, to]) => {
            const [family, name] = from.split('|');
            return [v.familyLabel(family!), html`<code>${name}</code>`, html`<code>${to}</code>`];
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
          rows: v.families.flatMap((f) =>
            v.wholesOf(f.id).map((whole) => [
              v.familyLabel(f.id),
              html`<code>${whole}</code>`,
              html`${(v.partsOf(`${f.id}|${whole}`) ?? []).map((c, i) => html`${i ? ', ' : ''}<code>${v.claimPath(c)}</code>`)}`,
            ]),
          ),
        })}
      </section>`;
  },
};

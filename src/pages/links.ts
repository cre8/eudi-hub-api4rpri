import type { Received } from '../lib/api.ts';
import type { CombinationsStats } from '../lib/contract.ts';
import { dataTable, heatmap } from '../ui/charts.ts';
import { type Html, L, fmt, html, pct, route } from '../ui/dom.ts';
import { claimHref, claimName, familyHref, pageHeader } from '../ui/parts.ts';
import { familySelect } from './fields.ts';
import type { PageModule } from './page.ts';

export const linksPage: PageModule<Received<CombinationsStats>> = {
  section: 'links',
  load: (api, { params }) => api.combinations(params.family),
  title: () => L('Links', 'Zusammenhänge'),
  render(v, { data }): Html {
    const { family, combos, fields, pairs } = data;
    // Parties that ask for the fields of the row and of the column in one intended use.
    const both = (r: number, c: number) => data.matrix[r]![c]!;

    // A number of parties that opens the search listing them.
    const numberLink = (n: number, params: Record<string, string>) => html`<a class="num-link" href="${route('search', params)}">${fmt(n)}</a>`;

    return html`
      ${pageHeader(
        L('Links', 'Zusammenhänge'),
        L(
          'What is asked for together. "Together" means named in the same intended use: the register has no way to say whether a wallet must present all of them or one of them. Counted in parties, so a party that registered the same request several times counts once.',
          'Was zusammen angefragt wird. „Zusammen“ heißt: in derselben beabsichtigten Verwendung genannt. Das Register kann nicht ausdrücken, ob eine Wallet alle oder nur einen davon vorlegen muss. Gezählt werden Beteiligte: Wer dieselbe Anfrage mehrfach registriert hat, zählt einmal.',
        ),
      )}
      <section class="card">
        <h2>${L('Credentials in the same intended use', 'Nachweise in derselben beabsichtigten Verwendung')}</h2>
        <p class="sub">${L(
          `${fmt(data.usesWithOne)} of ${fmt(data.usesWithCredential)} intended uses name a single credential.`,
          `${fmt(data.usesWithOne)} von ${fmt(data.usesWithCredential)} beabsichtigten Verwendungen nennen einen einzigen Nachweis.`,
        )} ${combos.length ? L('The others name these together:', 'Die übrigen nennen diese zusammen:') : ''}</p>
        ${combos.length
          ? dataTable({
              head: [L('Credentials', 'Nachweise'), L('Parties', 'Beteiligte'), L('Intended uses', 'Beabsichtigte Verwendungen')],
              rows: combos.map((c) => [
                html`${c.families.map((f, i) => html`${i ? ' + ' : ''}<a href="${familyHref(f)}">${v.familyLabel(f)}</a>`)}`,
                numberLink(c.parties, { combo: c.id }),
                c.uses,
              ]),
            })
          : ''}
      </section>
      <section class="card">
        <div class="section-head"><h2>${L('Fields asked for together', 'Zusammen angefragte Felder')}</h2>${familySelect(v, data.families, family, 'links')}</div>
        <p class="sub">${L(
          'Row: the parties asking for this field, with their number. Cell: share of them that also ask for the column field in the same intended use. Read a row as "those asking for X also asked for Y"; rows with few parties say little.',
          'Zeile: die Beteiligten, die dieses Feld anfragen, mit ihrer Zahl. Zelle: Anteil davon, der in derselben beabsichtigten Verwendung auch das Feld der Spalte anfragt. Eine Zeile liest sich als „wer X anfragt, fragt auch Y an“; Zeilen mit wenigen Beteiligten sagen wenig aus.',
        )}</p>
        ${fields.length < 2
          ? html`<p class="empty">${L('Fewer than two fields, nothing to compare.', 'Weniger als zwei Felder, nichts zu vergleichen.')}</p>`
          : heatmap(
              {
                rows: fields.map((c) => ({ label: `${v.claimLabel(c.key)} (${fmt(c.parties)})`, href: claimHref(c.key) })),
                cols: fields.map((c) => ({ label: v.claimLabel(c.key), href: claimHref(c.key) })),
                href: (r, c) => route('search', { field: fields[r]!.key, with: fields[c]!.key }),
                share: (r, c) => both(r, c) / fields[r]!.parties,
                tip: (r, c) => {
                  const n = both(r, c);
                  const base = fields[r]!.parties;
                  const x = v.claimLabel(fields[r]!.key);
                  const y = v.claimLabel(fields[c]!.key);
                  return L(
                    `${fmt(n)} of ${fmt(base)} parties asking for ${x} also ask for ${y} (${pct(n / base)})`,
                    `${fmt(n)} von ${fmt(base)} Beteiligten mit ${x} fragen auch ${y} an (${pct(n / base)})`,
                  );
                },
              },
              { legend: L('Share of the row', 'Anteil der Zeile'), diagonal: false },
            )}
        <h3>${L('Most frequent pairs', 'Häufigste Paare')}</h3>
        ${dataTable({
          head: [
            L('Field', 'Feld'),
            L('Together with', 'Zusammen mit'),
            L('Parties with both', 'Beteiligte mit beiden'),
            L('Of those with the first', 'Anteil am ersten'),
            L('Of those with the second', 'Anteil am zweiten'),
          ],
          rows: pairs.map((p) => [
            html`<a href="${claimHref(p.x)}">${claimName(v, p.x)}</a>`,
            html`<a href="${claimHref(p.y)}">${claimName(v, p.y)}</a>`,
            numberLink(p.parties, { field: p.x, with: p.y }),
            pct(p.parties / p.ofX),
            pct(p.parties / p.ofY),
          ]),
        })}
        <p><a href="${route('fields', { family })}">${L('Field details', 'Details zu den Feldern')}</a></p>
      </section>`;
  },
};

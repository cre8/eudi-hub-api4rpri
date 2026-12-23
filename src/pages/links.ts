import type { Analytics } from '../lib/analytics.ts';
import { dataTable, heatmap } from '../ui/charts.ts';
import { type Html, L, fmt, html, pct, route } from '../ui/dom.ts';
import { claimHref, claimName, familyHref, pageHeader } from '../ui/parts.ts';
import { familySelect } from './fields.ts';

export function linksPage(a: Analytics, familyParam?: string): Html {
  const family = familyParam && a.families.has(familyParam) ? familyParam : 'pid';
  const all = a.claimStats(family);
  const claims = all.slice(0, 16);
  const both = (x: string, y: string) => a.partiesWith([x, y], 'claim').size;

  // Intended uses that name more than one credential, by the set they name.
  const combos = new Map<string, { id: string; families: string[]; uses: number; parties: Set<string> }>();
  for (const u of a.uses) {
    if (u.families.size < 2) continue;
    const id = a.comboOf(u);
    let c = combos.get(id);
    if (!c) combos.set(id, (c = { id, families: [...u.families].sort(), uses: 0, parties: new Set() }));
    c.uses++;
    c.parties.add(u.rp.id);
  }
  const comboRows = [...combos.values()].sort((x, y) => y.parties.size - x.parties.size || y.uses - x.uses);
  const withCredential = a.uses.filter((u) => u.families.size > 0).length;
  const single = a.uses.filter((u) => u.families.size === 1).length;

  // All pairs of fields of the family, by how many parties ask for both in one intended use.
  const pairs: { x: string; y: string; n: number; ofX: number; ofY: number }[] = [];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const n = both(all[i]!.key, all[j]!.key);
      if (n > 0) pairs.push({ x: all[i]!.key, y: all[j]!.key, n, ofX: all[i]!.rps.size, ofY: all[j]!.rps.size });
    }
  }
  pairs.sort((p, q) => q.n - p.n);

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
        `${fmt(single)} of ${fmt(withCredential)} intended uses name a single credential.`,
        `${fmt(single)} von ${fmt(withCredential)} beabsichtigten Verwendungen nennen einen einzigen Nachweis.`,
      )} ${comboRows.length ? L('The others name these together:', 'Die übrigen nennen diese zusammen:') : ''}</p>
      ${comboRows.length
        ? dataTable({
            head: [L('Credentials', 'Nachweise'), L('Parties', 'Beteiligte'), L('Intended uses', 'Beabsichtigte Verwendungen')],
            rows: comboRows.map((c) => [
              html`${c.families.map((f, i) => html`${i ? ' + ' : ''}<a href="${familyHref(f)}">${a.familyLabel(f)}</a>`)}`,
              numberLink(c.parties.size, { combo: c.id }),
              c.uses,
            ]),
          })
        : ''}
    </section>
    <section class="card">
      <div class="section-head"><h2>${L('Fields asked for together', 'Zusammen angefragte Felder')}</h2>${familySelect(a, family, 'links')}</div>
      <p class="sub">${L(
        'Row: the parties asking for this field, with their number. Cell: share of them that also ask for the column field in the same intended use. Read a row as "those asking for X also asked for Y"; rows with few parties say little.',
        'Zeile: die Beteiligten, die dieses Feld anfragen, mit ihrer Zahl. Zelle: Anteil davon, der in derselben beabsichtigten Verwendung auch das Feld der Spalte anfragt. Eine Zeile liest sich als „wer X anfragt, fragt auch Y an“; Zeilen mit wenigen Beteiligten sagen wenig aus.',
      )}</p>
      ${claims.length < 2
        ? html`<p class="empty">${L('Fewer than two fields, nothing to compare.', 'Weniger als zwei Felder, nichts zu vergleichen.')}</p>`
        : heatmap(
            {
              rows: claims.map((c) => ({ label: `${a.claimLabel(c.key)} (${fmt(c.rps.size)})`, href: claimHref(c.key) })),
              cols: claims.map((c) => ({ label: a.claimLabel(c.key), href: claimHref(c.key) })),
              href: (r, c) => route('search', { field: claims[r]!.key, with: claims[c]!.key }),
              share: (r, c) => both(claims[r]!.key, claims[c]!.key) / claims[r]!.rps.size,
              tip: (r, c) => {
                const n = both(claims[r]!.key, claims[c]!.key);
                const base = claims[r]!.rps.size;
                const x = a.claimLabel(claims[r]!.key);
                const y = a.claimLabel(claims[c]!.key);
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
        rows: pairs.slice(0, 20).map((p) => [
          html`<a href="${claimHref(p.x)}">${claimName(a, p.x)}</a>`,
          html`<a href="${claimHref(p.y)}">${claimName(a, p.y)}</a>`,
          numberLink(p.n, { field: p.x, with: p.y }),
          pct(p.n / p.ofX),
          pct(p.n / p.ofY),
        ]),
      })}
      <p><a href="${route('fields', { family })}">${L('Field details', 'Details zu den Feldern')}</a></p>
    </section>`;
}

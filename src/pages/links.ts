import type { Analytics } from '../lib/analytics.ts';
import { dataTable, figure, heatmap } from '../ui/charts.ts';
import { type Html, L, fmt, html, pct, route } from '../ui/dom.ts';
import { claimHref, familyHref, pageHeader } from '../ui/parts.ts';
import { familySelect } from './fields.ts';

export function linksPage(a: Analytics, familyParam?: string): Html {
  const families = a.familiesByDemand().filter((f) => f.uses > 0);
  const family = familyParam && a.families.has(familyParam) ? familyParam : 'pid';
  const claims = a.claimStats(family).slice(0, 16);
  const usesWith = (k: string) => a.usesOfClaim(k).length;
  const fl = (id: string) => a.familyLabel(id);

  // All pairs of fields of the family, by how many intended uses ask for both.
  const all = a.claimStats(family);
  const pairs: { x: string; y: string; n: number; ofX: number; ofY: number }[] = [];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const n = a.together(all[i]!.key, all[j]!.key, 'claim');
      if (n > 0) pairs.push({ x: all[i]!.key, y: all[j]!.key, n, ofX: all[i]!.uses, ofY: all[j]!.uses });
    }
  }
  pairs.sort((p, q) => q.n - p.n);
  const legend = L('Share of the row', 'Anteil der Zeile');

  return html`
    ${pageHeader(
      L('Links', 'Zusammenhänge'),
      L(
        'What is asked for together. "Together" means named in the same intended use: the register has no way to say whether a wallet must present all of them or one of them.',
        'Was zusammen angefragt wird. „Zusammen“ heißt: in derselben beabsichtigten Verwendung genannt. Das Register kann nicht ausdrücken, ob eine Wallet alle oder nur einen davon vorlegen muss.',
      ),
    )}
    ${figure(
      L('Credentials in the same intended use', 'Nachweise in derselben beabsichtigten Verwendung'),
      L(
        'Row: intended uses asking for this credential. Cell: share of them that also name the column credential.',
        'Zeile: beabsichtigte Verwendungen mit diesem Nachweis. Zelle: Anteil davon, der auch den Nachweis der Spalte nennt.',
      ),
      heatmap(
        {
          rows: families.map((f) => ({ label: fl(f.family.id), href: familyHref(f.family.id) })),
          cols: families.map((f) => ({ label: fl(f.family.id), href: familyHref(f.family.id) })),
          share: (r, c) => a.together(families[r]!.family.id, families[c]!.family.id, 'family') / families[r]!.uses,
          tip: (r, c) => {
            const n = a.together(families[r]!.family.id, families[c]!.family.id, 'family');
            const row = fl(families[r]!.family.id);
            const col = fl(families[c]!.family.id);
            return L(
              `${fmt(n)} of ${fmt(families[r]!.uses)} intended uses with ${row} also name ${col}`,
              `${fmt(n)} von ${fmt(families[r]!.uses)} beabsichtigten Verwendungen mit „${row}“ nennen auch „${col}“`,
            );
          },
        },
        { legend, diagonal: false },
      ),
    )}
    <section class="card">
      <div class="section-head"><h2>${L('Fields asked for together', 'Zusammen angefragte Felder')}</h2>${familySelect(a, family, 'links')}</div>
      <p class="sub">${L(
        'Row: intended uses asking for this field. Cell: share of them that also ask for the column field. Read a row as "those asking for X also asked for Y".',
        'Zeile: beabsichtigte Verwendungen mit diesem Feld. Zelle: Anteil davon, der auch das Feld der Spalte anfragt. Eine Zeile liest sich als „wer X anfragt, fragt auch Y an“.',
      )}</p>
      ${claims.length < 2
        ? html`<p class="empty">${L('Fewer than two fields, nothing to compare.', 'Weniger als zwei Felder, nichts zu vergleichen.')}</p>`
        : heatmap(
            {
              rows: claims.map((c) => ({ label: c.path, href: claimHref(c.key) })),
              cols: claims.map((c) => ({ label: c.path, href: claimHref(c.key) })),
              share: (r, c) => a.together(claims[r]!.key, claims[c]!.key, 'claim') / usesWith(claims[r]!.key),
              tip: (r, c) => {
                const n = a.together(claims[r]!.key, claims[c]!.key, 'claim');
                const base = usesWith(claims[r]!.key);
                return L(
                  `${fmt(n)} of ${fmt(base)} intended uses with ${claims[r]!.path} also ask for ${claims[c]!.path} (${pct(n / base)})`,
                  `${fmt(n)} von ${fmt(base)} beabsichtigten Verwendungen mit ${claims[r]!.path} fragen auch ${claims[c]!.path} an (${pct(n / base)})`,
                );
              },
            },
            { legend, diagonal: false },
          )}
      <h3>${L('Most frequent pairs', 'Häufigste Paare')}</h3>
      ${dataTable({
        head: [
          L('Field', 'Feld'),
          L('Together with', 'Zusammen mit'),
          L('Intended uses with both', 'Verwendungen mit beiden'),
          L('Of those with the first', 'Anteil am ersten'),
          L('Of those with the second', 'Anteil am zweiten'),
        ],
        rows: pairs.slice(0, 20).map((p) => [
          html`<a href="${claimHref(p.x)}">${a.claimLabel(p.x)}</a>`,
          html`<a href="${claimHref(p.y)}">${a.claimLabel(p.y)}</a>`,
          p.n,
          pct(p.n / p.ofX),
          pct(p.n / p.ofY),
        ]),
      })}
      <p><a href="${route('fields', { family })}">${L('Field details', 'Details zu den Feldern')}</a></p>
    </section>`;
}

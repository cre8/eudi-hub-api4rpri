import type { Analytics } from '../lib/analytics.ts';
import { dataTable, figure, heatmap } from '../ui/charts.ts';
import { type Html, fmt, html, pct, route } from '../ui/dom.ts';
import { claimHref, familyHref, pageHeader } from '../ui/parts.ts';

export function linksPage(a: Analytics, familyParam?: string): Html {
  const families = a.familiesByDemand().filter((f) => f.uses > 0);
  const family = familyParam && a.families.has(familyParam) ? familyParam : 'pid';
  const claims = a.claimStats(family).slice(0, 16);
  const usesWith = (k: string) => a.usesOfClaim(k).length;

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

  return html`
    ${pageHeader('Links', 'What is asked for together. "Together" means named in the same intended use: the register has no way to say whether a wallet must present all of them or one of them.')}
    ${figure(
      'Credentials in the same intended use',
      'Row: intended uses asking for this credential. Cell: share of them that also name the column credential.',
      heatmap(
        {
          rows: families.map((f) => ({ label: f.family.label, href: familyHref(f.family.id) })),
          cols: families.map((f) => ({ label: f.family.label, href: familyHref(f.family.id) })),
          share: (r, c) => a.together(families[r]!.family.id, families[c]!.family.id, 'family') / families[r]!.uses,
          tip: (r, c) => {
            const n = a.together(families[r]!.family.id, families[c]!.family.id, 'family');
            return `${fmt(n)} of ${fmt(families[r]!.uses)} intended uses with ${families[r]!.family.label} also name ${families[c]!.family.label}`;
          },
        },
        { legend: 'Share of the row', diagonal: false },
      ),
    )}
    <section class="card">
      <div class="section-head"><h2>Fields asked for together</h2>
        <form class="inline-form" data-nav="links"><label class="filter"><span>Credential</span><select name="family">${families.map(
          (f) => html`<option value="${f.family.id}"${f.family.id === family ? html` selected` : ''}>${f.family.label}</option>`,
        )}</select></label></form></div>
      <p class="sub">Row: intended uses asking for this field. Cell: share of them that also ask for the column field. Read a row as "those asking for X also asked for Y".</p>
      ${claims.length < 2
        ? html`<p class="empty">Fewer than two fields, nothing to compare.</p>`
        : heatmap(
            {
              rows: claims.map((c) => ({ label: c.path, href: claimHref(c.key) })),
              cols: claims.map((c) => ({ label: c.path, href: claimHref(c.key) })),
              share: (r, c) => a.together(claims[r]!.key, claims[c]!.key, 'claim') / usesWith(claims[r]!.key),
              tip: (r, c) => {
                const n = a.together(claims[r]!.key, claims[c]!.key, 'claim');
                const base = usesWith(claims[r]!.key);
                return `${fmt(n)} of ${fmt(base)} intended uses with ${claims[r]!.path} also ask for ${claims[c]!.path} (${pct(n / base)})`;
              },
            },
            { legend: 'Share of the row', diagonal: false },
          )}
      <h3>Most frequent pairs</h3>
      ${dataTable({
        head: ['Field', 'Together with', 'Intended uses with both', 'Of those with the first', 'Of those with the second'],
        rows: pairs.slice(0, 20).map((p) => [
          html`<a href="${claimHref(p.x)}">${a.claimLabel(p.x)}</a>`,
          html`<a href="${claimHref(p.y)}">${a.claimLabel(p.y)}</a>`,
          p.n,
          pct(p.n / p.ofX),
          pct(p.n / p.ofY),
        ]),
      })}
      <p><a href="${route('fields', { family })}">Field details</a></p>
    </section>`;
}

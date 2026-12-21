import type { Analytics } from '../lib/analytics.ts';
import { columns, figure, hbar, heatmap, statTiles } from '../ui/charts.ts';
import { type Html, fmt, html, pct, pick, route, truncate } from '../ui/dom.ts';
import { claimHref, familyHref, notFound, pageHeader, rpHref, rpLink, useCard } from '../ui/parts.ts';

function familySelect(a: Analytics, current: string, path: string): Html {
  return html`<form class="inline-form" data-nav="${path}"><label class="filter"><span>Credential</span>
    <select name="family">${a
      .familiesByDemand()
      .filter((f) => f.uses > 0)
      .map((f) => html`<option value="${f.family.id}"${f.family.id === current ? html` selected` : ''}>${f.family.label}</option>`)}</select>
  </label></form>`;
}

export function fieldsPage(a: Analytics, familyParam?: string): Html {
  const family = familyParam && a.families.has(familyParam) ? familyParam : 'pid';
  const label = a.familyLabel(family);
  const claims = a.claimStats(family);
  const uses = a.usesOfFamily(family);

  // How many fields each intended use asks for, across all its credentials.
  const sizes = a.uses.map((u) => u.claims.size);
  const maxSize = Math.max(0, ...sizes);
  const buckets = [1, 2, 3, 4, 5, 6, 8, 10, 13, 16, 21, 31];
  const bucketOf = (n: number) => buckets.findLastIndex((b) => n >= b);
  const histogram = buckets.map((b, i) => {
    const hi = (buckets[i + 1] ?? maxSize + 1) - 1;
    const name = b === hi ? `${b}` : i === buckets.length - 1 ? `${b}+` : `${b}–${hi}`;
    const value = sizes.filter((s) => s > 0 && bucketOf(s) === i).length;
    return { label: name, value, tip: `${value} intended uses ask for ${name} fields` };
  });
  const sorted = [...a.uses].sort((x, y) => x.claims.size - y.claims.size);
  const median = sorted[Math.floor(sorted.length / 2)]?.claims.size ?? 0;

  const topClaims = claims.slice(0, 18);
  const rps = [...new Set(uses.map((u) => u.rp.id))]
    .map((id) => a.rp(id)!)
    .map((rp) => ({ rp, keys: new Set(a.uses.filter((u) => u.rp.id === rp.id).flatMap((u) => [...u.claims])) }))
    .sort((x, y) => y.keys.size - x.keys.size);

  return html`
    ${pageHeader('Requested fields', 'Which fields relying parties ask for, and how much each intended use asks for. Fields of the mdoc and SD-JWT variants are mapped to one name, so "birth_date" and "birthdate" count together.')}
    ${statTiles([
      { label: 'Median fields per intended use', value: median },
      { label: 'Smallest request', value: sorted[0]?.claims.size ?? 0, note: 'fields' },
      { label: 'Largest request', value: maxSize, note: 'fields' },
      { label: 'Ask only for an age check', value: a.uses.filter((u) => u.claims.size > 0 && [...u.claims].every((k) => /\|age_(equal_or_over|over)/.test(k))).length, note: 'intended uses' },
    ])}
    ${figure(
      'Fields per intended use',
      'Number of intended uses by how many fields they ask for, all credentials together',
      columns(histogram, { every: 1 }),
      { head: ['Fields', 'Intended uses'], rows: histogram.map((b) => [b.label, b.value]) },
    )}
    <section class="card">
      <div class="section-head"><h2>Fields of the ${label}</h2>${familySelect(a, family, 'fields')}</div>
      <div class="grid-2">
        <div>
          <h3>Most requested</h3>
          <p class="sub">Parties asking for the field, out of ${fmt(new Set(uses.map((u) => u.rp.id)).size)} that ask for the ${label}</p>
          ${hbar(
            claims.slice(0, 25).map((c) => ({ label: c.path, value: c.rps.size, href: claimHref(c.key), tip: `${c.path}: ${fmt(c.rps.size)} parties, ${fmt(c.uses)} intended uses` })),
          )}
        </div>
        <div>
          <h3>Who asks for what</h3>
          <p class="sub">A filled cell: the party asks for the field in at least one intended use. Top ${topClaims.length} fields.</p>
          ${heatmap(
            {
              rows: rps.map(({ rp }) => ({ label: truncate(rp.name, 34), href: rpHref(rp.id) })),
              cols: topClaims.map((c) => ({ label: c.path, href: claimHref(c.key) })),
              share: (r, c) => (rps[r]!.keys.has(topClaims[c]!.key) ? 0.6 : 0),
              tip: (r, c) => `${rps[r]!.rp.name} ${rps[r]!.keys.has(topClaims[c]!.key) ? 'asks' : 'does not ask'} for ${topClaims[c]!.path}`,
            },
            { legend: '' },
          )}
        </div>
      </div>
    </section>
    <div class="grid-2">
      <section class="card">
        <h2>Smallest requests</h2>
        ${sorted.filter((u) => u.claims.size > 0).slice(0, 8).map((u) => useCard(a, u.rp, u.use, { showRp: true }))}
      </section>
      <section class="card">
        <h2>Largest requests</h2>
        ${sorted.slice(-8).reverse().map((u) => html`<article class="use"><h4>${rpLink(u.rp)} <span class="count">${u.claims.size} fields</span></h4><p class="purpose">${pick(u.use.purpose)}</p></article>`)}
      </section>
    </div>`;
}

export function fieldPage(a: Analytics, key: string): Html {
  const uses = a.usesOfClaim(key);
  if (uses.length === 0) return notFound(`The field ${key}`);
  const family = a.claimFamily(key);
  const path = a.claimLabel(key);
  const familyUses = a.usesOfFamily(family).length;
  const rps = new Set(uses.map((u) => u.rp.id));
  const also = a.alsoRequested(key).slice(0, 20);
  const aliases = Object.entries(a.register.claimAliases).filter(([from, to]) => from.startsWith(`${family}|`) && to === path).map(([from]) => from.slice(family.length + 1));
  return html`
    ${pageHeader(path, html`A field of the <a href="${familyHref(family)}">${a.familyLabel(family)}</a>.${aliases.length ? ` Also counted under: ${aliases.join(', ')}.` : ''}`)}
    ${statTiles([
      { label: 'Requested by', value: rps.size, note: 'relying parties' },
      { label: 'Intended uses', value: uses.length, note: `${pct(uses.length / familyUses)} of those asking for the ${a.familyLabel(family)}` },
    ])}
    ${figure(
      'Parties asking for this field also asked for',
      'Share of the intended uses with this field that also ask for the other field',
      hbar(
        also.map((x) => ({
          label: `${a.claimFamily(x.key) === family ? '' : `${a.familyLabel(a.claimFamily(x.key))}: `}${a.claimLabel(x.key)}`,
          value: x.share,
          href: claimHref(x.key),
          tip: `${fmt(x.count)} of ${fmt(uses.length)} intended uses also ask for ${a.claimLabel(x.key)}`,
        })),
        { max: 1, format: pct },
      ),
      { head: ['Field', 'Intended uses', 'Share'], rows: also.map((x) => [a.claimLabel(x.key), x.count, pct(x.share)]) },
    )}
    <section>
      <h2>Intended uses asking for ${path}</h2>
      <div class="uses">${uses.map((u) => useCard(a, u.rp, u.use, { showRp: true, highlight: key }))}</div>
    </section>
    <p><a href="${route('fields', { family })}">All fields of the ${a.familyLabel(family)}</a></p>`;
}


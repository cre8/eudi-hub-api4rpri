import type { Analytics } from '../lib/analytics.ts';
import { columns, figure, hbar, heatmap, statTiles } from '../ui/charts.ts';
import { type Html, L, LH, fmt, html, pct, pick, route, truncate } from '../ui/dom.ts';
import { claimHref, familyHref, notFound, pageHeader, rpHref, rpLink, useCard } from '../ui/parts.ts';

export function familySelect(a: Analytics, current: string, path: string): Html {
  return html`<form class="inline-form" data-nav="${path}"><label class="filter"><span>${L('Credential', 'Nachweis')}</span>
    <select name="family">${a
      .familiesByDemand()
      .filter((f) => f.uses > 0)
      .map((f) => html`<option value="${f.family.id}"${f.family.id === current ? html` selected` : ''}>${a.familyLabel(f.family.id)}</option>`)}</select>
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
    return {
      label: name,
      value,
      tip: L(`${value} intended uses ask for ${name} fields`, `${value} beabsichtigte Verwendungen fragen ${name} Felder an`),
    };
  });
  const sorted = [...a.uses].sort((x, y) => x.claims.size - y.claims.size);
  const median = sorted[Math.floor(sorted.length / 2)]?.claims.size ?? 0;
  const ageOnly = a.uses.filter((u) => u.claims.size > 0 && [...u.claims].every((k) => /\|age_(equal_or_over|over)/.test(k))).length;

  const topClaims = claims.slice(0, 18);
  const rps = [...new Set(uses.map((u) => u.rp.id))]
    .map((id) => a.rp(id)!)
    .map((rp) => ({ rp, keys: new Set(a.uses.filter((u) => u.rp.id === rp.id).flatMap((u) => [...u.claims])) }))
    .sort((x, y) => y.keys.size - x.keys.size);
  const askers = new Set(uses.map((u) => u.rp.id)).size;

  return html`
    ${pageHeader(
      L('Requested fields', 'Angefragte Felder'),
      L(
        'Which fields relying parties ask for, and how much each intended use asks for. Fields of the mdoc and SD-JWT variants are mapped to one name, so "birth_date" and "birthdate" count together.',
        'Welche Felder vertrauende Beteiligte anfragen und wie viel jede beabsichtigte Verwendung anfragt. Felder der mdoc- und SD-JWT-Varianten sind auf einen Namen abgebildet, „birth_date“ und „birthdate“ zählen also zusammen.',
      ),
    )}
    ${statTiles([
      { label: L('Median fields per intended use', 'Median der Felder je Verwendung'), value: median },
      { label: L('Smallest request', 'Kleinste Anfrage'), value: sorted[0]?.claims.size ?? 0, note: L('fields', 'Felder') },
      { label: L('Largest request', 'Größte Anfrage'), value: maxSize, note: L('fields', 'Felder') },
      { label: L('Ask only for an age check', 'Fragen nur eine Altersprüfung an'), value: ageOnly, note: L('intended uses', 'beabsichtigte Verwendungen') },
    ])}
    ${figure(
      L('Fields per intended use', 'Felder je beabsichtigter Verwendung'),
      L('Number of intended uses by how many fields they ask for, all credentials together', 'Anzahl der beabsichtigten Verwendungen nach Zahl der angefragten Felder, alle Nachweise zusammen'),
      columns(histogram, { every: 1 }),
      { head: [L('Fields', 'Felder'), L('Intended uses', 'Beabsichtigte Verwendungen')], rows: histogram.map((b) => [b.label, b.value]) },
    )}
    <section class="card">
      <div class="section-head"><h2>${L(`Fields of the ${label}`, `Felder des Nachweises „${label}“`)}</h2>${familySelect(a, family, 'fields')}</div>
      <div class="grid-2">
        <div>
          <h3>${L('Most requested', 'Am häufigsten angefragt')}</h3>
          <p class="sub">${L(
            `Parties asking for the field, out of ${fmt(askers)} that ask for the ${label}`,
            `Beteiligte, die das Feld anfragen, von ${fmt(askers)}, die den Nachweis „${label}“ anfragen`,
          )}</p>
          ${hbar(
            claims.slice(0, 25).map((c) => ({
              label: c.path,
              value: c.rps.size,
              href: claimHref(c.key),
              tip: L(`${c.path}: ${fmt(c.rps.size)} parties, ${fmt(c.uses)} intended uses`, `${c.path}: ${fmt(c.rps.size)} Beteiligte, ${fmt(c.uses)} beabsichtigte Verwendungen`),
            })),
          )}
        </div>
        <div>
          <h3>${L('Who asks for what', 'Wer fragt was an')}</h3>
          <p class="sub">${L(
            `A filled cell: the party asks for the field in at least one intended use. Top ${topClaims.length} fields.`,
            `Gefüllte Zelle: Der Beteiligte fragt das Feld in mindestens einer beabsichtigten Verwendung an. Die ${topClaims.length} häufigsten Felder.`,
          )}</p>
          ${heatmap(
            {
              rows: rps.map(({ rp }) => ({ label: truncate(rp.name, 34), href: rpHref(rp.id) })),
              cols: topClaims.map((c) => ({ label: c.path, href: claimHref(c.key) })),
              share: (r, c) => (rps[r]!.keys.has(topClaims[c]!.key) ? 0.6 : 0),
              tip: (r, c) => {
                const asks = rps[r]!.keys.has(topClaims[c]!.key);
                const name = rps[r]!.rp.name;
                const field = topClaims[c]!.path;
                return asks
                  ? L(`${name} asks for ${field}`, `${name} fragt ${field} an`)
                  : L(`${name} does not ask for ${field}`, `${name} fragt ${field} nicht an`);
              },
            },
            { legend: '' },
          )}
        </div>
      </div>
    </section>
    <div class="grid-2">
      <section class="card">
        <h2>${L('Smallest requests', 'Kleinste Anfragen')}</h2>
        ${sorted.filter((u) => u.claims.size > 0).slice(0, 8).map((u) => useCard(a, u.rp, u.use, { showRp: true }))}
      </section>
      <section class="card">
        <h2>${L('Largest requests', 'Größte Anfragen')}</h2>
        ${sorted
          .slice(-8)
          .reverse()
          .map((u) => html`<article class="use"><h4>${rpLink(u.rp)} <span class="count">${u.claims.size} ${L('fields', 'Felder')}</span></h4><p class="purpose">${pick(u.use.purpose)}</p></article>`)}
      </section>
    </div>`;
}

export function fieldPage(a: Analytics, key: string): Html {
  const uses = a.usesOfClaim(key);
  if (uses.length === 0) return notFound(L(`The field ${key}`, `Das Feld ${key}`));
  const family = a.claimFamily(key);
  const path = a.claimLabel(key);
  const familyLabel = a.familyLabel(family);
  const familyUses = a.usesOfFamily(family).length;
  const rps = new Set(uses.map((u) => u.rp.id));
  const also = a.alsoRequested(key).slice(0, 20);
  const aliases = Object.entries(a.register.claimAliases)
    .filter(([from, to]) => from.startsWith(`${family}|`) && to === path)
    .map(([from]) => from.slice(family.length + 1));
  const familyLink = html`<a href="${familyHref(family)}">${familyLabel}</a>`;
  return html`
    ${pageHeader(
      path,
      LH(
        html`A field of the ${familyLink}.${aliases.length ? ` Also counted under: ${aliases.join(', ')}.` : ''}`,
        html`Ein Feld des Nachweises ${familyLink}.${aliases.length ? ` Zählt auch unter: ${aliases.join(', ')}.` : ''}`,
      ),
    )}
    ${statTiles([
      { label: L('Requested by', 'Angefragt von'), value: rps.size, note: L('relying parties', 'vertrauenden Beteiligten') },
      {
        label: L('Intended uses', 'Beabsichtigte Verwendungen'),
        value: uses.length,
        note: L(`${pct(uses.length / familyUses)} of those asking for the ${familyLabel}`, `${pct(uses.length / familyUses)} derer, die „${familyLabel}“ anfragen`),
      },
    ])}
    ${figure(
      L('Parties asking for this field also asked for', 'Wer dieses Feld anfragt, fragt auch an'),
      L('Share of the intended uses with this field that also ask for the other field', 'Anteil der beabsichtigten Verwendungen mit diesem Feld, die auch das andere Feld anfragen'),
      hbar(
        also.map((x) => ({
          label: `${a.claimFamily(x.key) === family ? '' : `${a.familyLabel(a.claimFamily(x.key))}: `}${a.claimLabel(x.key)}`,
          value: x.share,
          href: claimHref(x.key),
          tip: L(
            `${fmt(x.count)} of ${fmt(uses.length)} intended uses also ask for ${a.claimLabel(x.key)}`,
            `${fmt(x.count)} von ${fmt(uses.length)} beabsichtigten Verwendungen fragen auch ${a.claimLabel(x.key)} an`,
          ),
        })),
        { max: 1, format: pct },
      ),
      {
        head: [L('Field', 'Feld'), L('Intended uses', 'Beabsichtigte Verwendungen'), L('Share', 'Anteil')],
        rows: also.map((x) => [a.claimLabel(x.key), x.count, pct(x.share)]),
      },
    )}
    <section class="card">
      <h2>${L(`Intended uses asking for ${path}`, `Beabsichtigte Verwendungen, die ${path} anfragen`)}</h2>
      <div class="uses">${uses.map((u) => useCard(a, u.rp, u.use, { showRp: true, highlight: key }))}</div>
    </section>
    <p><a href="${route('fields', { family })}">${L(`All fields of the ${familyLabel}`, `Alle Felder des Nachweises „${familyLabel}“`)}</a></p>`;
}

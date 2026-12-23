import type { Analytics, UseRef } from '../lib/analytics.ts';
import { CATEGORIES, OTHER_CATEGORY } from '../lib/categories.ts';
import { CLAIM_PARENTS, childrenOf, isAgeCheck } from '../lib/fields.ts';
import { columns, figure, hbar, heatmap, statTiles } from '../ui/charts.ts';
import { type Html, L, LH, fmt, html, pct, pick, route, truncate } from '../ui/dom.ts';
import { catLabel, claimHref, claimName, familyHref, notFound, pageHeader, rpHref, rpLink, useCard } from '../ui/parts.ts';

export function familySelect(a: Analytics, current: string, path: string): Html {
  return html`<form class="inline-form" data-nav="${path}"><label class="filter"><span>${L('Credential', 'Nachweis')}</span>
    <select name="family">${a
      .familiesByDemand()
      .filter((f) => f.uses > 0)
      .map((f) => html`<option value="${f.family.id}"${f.family.id === current ? html` selected` : ''}>${a.familyLabel(f.family.id)}</option>`)}</select>
  </label></form>`;
}

function median(values: number[]): number {
  const v = [...values].sort((x, y) => x - y);
  if (v.length === 0) return 0;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

const partiesOf = (uses: UseRef[]) => new Set(uses.map((u) => u.rp.id));

export function fieldsPage(a: Analytics, familyParam?: string): Html {
  const family = familyParam && a.families.has(familyParam) ? familyParam : 'pid';
  const label = a.familyLabel(family);
  const claims = a.claimStats(family);
  const uses = a.usesOfFamily(family);

  // How many fields each intended use asks for, across all its credentials.
  const withFields = a.uses.filter((u) => u.size > 0);
  const sizes = withFields.map((u) => u.size);
  const maxSize = Math.max(0, ...sizes);
  // One bar per number of fields: equal steps, so the shape is not an effect of the grouping.
  const histogram = Array.from({ length: maxSize }, (_, i) => {
    const n = i + 1;
    const value = sizes.filter((s) => s === n).length;
    return {
      label: `${n}`,
      value,
      tip: L(
        `${fmt(value)} intended uses ask for ${n} ${n === 1 ? 'field' : 'fields'}`,
        `${fmt(value)} beabsichtigte Verwendungen fragen ${n} ${n === 1 ? 'Feld' : 'Felder'} an`,
      ),
    };
  });
  const sorted = [...withFields].sort((x, y) => x.size - y.size);
  const ageOnly = withFields.filter((u) => [...u.claims].every(isAgeCheck)).length;
  const pubSizes = withFields.filter((u) => u.rp.isPublic).map((u) => u.size);
  const privSizes = withFields.filter((u) => !u.rp.isPublic).map((u) => u.size);
  const usesNote = (n: number) => L(`fields, across ${fmt(n)} intended uses`, `Felder, über ${fmt(n)} beabsichtigte Verwendungen`);

  const topClaims = claims.slice(0, 18);
  const rps = [...partiesOf(uses)]
    .map((id) => a.rp(id)!)
    .map((rp) => ({ rp, keys: new Set(a.uses.filter((u) => u.rp.id === rp.id).flatMap((u) => [...u.claims])) }))
    .sort((x, y) => y.keys.size - x.keys.size);
  const askers = partiesOf(uses).size;

  // Rows of parties, each cell the share of the row's parties that ask for the field.
  const shareRows = (groups: { label: string; filter: Record<string, string>; uses: UseRef[] }[]) => {
    const rows = groups.map((g) => ({ ...g, parties: partiesOf(g.uses) })).filter((g) => g.parties.size > 0);
    const count = (r: number, c: number) => a.partiesWith([topClaims[c]!.key], 'claim', rows[r]!.uses).size;
    return {
      rows: rows.map((g) => ({ label: `${g.label} (${fmt(g.parties.size)})`, href: route('search', { ...g.filter, asks: family }) })),
      cols: topClaims.map((c) => ({ label: a.claimLabel(c.key), href: claimHref(c.key) })),
      href: (r: number, c: number) => route('search', { ...rows[r]!.filter, field: topClaims[c]!.key }),
      share: (r: number, c: number) => count(r, c) / rows[r]!.parties.size,
      tip: (r: number, c: number) => {
        const n = count(r, c);
        const of = rows[r]!.parties.size;
        const field = a.claimLabel(topClaims[c]!.key);
        return L(
          `${rows[r]!.label}: ${fmt(n)} of ${fmt(of)} parties ask for ${field} (${pct(n / of)})`,
          `${rows[r]!.label}: ${fmt(n)} von ${fmt(of)} Beteiligten fragen ${field} an (${pct(n / of)})`,
        );
      },
    };
  };
  const purposes = [...CATEGORIES, OTHER_CATEGORY]
    .map((c) => ({ label: catLabel(c.id), filter: { category: c.id }, uses: uses.filter((u) => u.use.categories.includes(c.id)) }))
    .sort((x, y) => partiesOf(y.uses).size - partiesOf(x.uses).size);
  const sectors = [
    { label: L('Public sector bodies', 'Öffentliche Stellen'), filter: { sector: 'public' }, uses: uses.filter((u) => u.rp.isPublic) },
    { label: L('Private', 'Privat'), filter: { sector: 'private' }, uses: uses.filter((u) => !u.rp.isPublic) },
  ];
  const shareLegend = L('Share of the row', 'Anteil der Zeile');
  const wholes = Object.entries(CLAIM_PARENTS[family] ?? {});

  return html`
    ${pageHeader(
      L('Requested fields', 'Angefragte Felder'),
      L(
        'Which fields relying parties ask for, and how much each intended use asks for. Fields of the mdoc and SD-JWT variants are mapped to one name, so "birth_date" and "birthdate" count together.',
        'Welche Felder vertrauende Beteiligte anfragen und wie viel jede beabsichtigte Verwendung anfragt. Felder der mdoc- und SD-JWT-Varianten sind auf einen Namen abgebildet, „birth_date“ und „birthdate“ zählen also zusammen.',
      ),
    )}
    ${statTiles([
      { label: L('Median fields per intended use', 'Median der Felder je Verwendung'), value: fmt(median(sizes)), note: usesNote(sizes.length) },
      { label: L('Median, public sector bodies', 'Median, öffentliche Stellen'), value: fmt(median(pubSizes)), note: usesNote(pubSizes.length), href: route('search', { sector: 'public', role: 'verifier' }) },
      { label: L('Median, private', 'Median, Private'), value: fmt(median(privSizes)), note: usesNote(privSizes.length), href: route('search', { sector: 'private', role: 'verifier' }) },
      { label: L('Largest request', 'Größte Anfrage'), value: maxSize, note: L('fields', 'Felder') },
      { label: L('Ask only for an age check', 'Fragen nur eine Altersprüfung an'), value: ageOnly, note: L('intended uses', 'beabsichtigte Verwendungen') },
    ])}
    ${figure(
      L('Fields per intended use', 'Felder je beabsichtigter Verwendung'),
      LH(
        html`Number of intended uses by how many fields they ask for, all credentials together. A whole address counts as its parts and several age thresholds count once; <a href="${route('quality')}">how fields are counted</a>.`,
        html`Anzahl der beabsichtigten Verwendungen nach Zahl der angefragten Felder, alle Nachweise zusammen. Eine ganze Anschrift zählt mit ihren Teilen, mehrere Altersgrenzen zählen einmal; <a href="${route('quality')}">so werden Felder gezählt</a>.`,
      ),
      columns(histogram, { every: 1 }),
      { head: [L('Fields', 'Felder'), L('Intended uses', 'Beabsichtigte Verwendungen')], rows: histogram.map((b) => [b.label, b.value]) },
    )}
    <section class="card">
      <div class="section-head"><h2>${L(`Fields of the ${label}`, `Felder des Nachweises „${label}“`)}</h2>${familySelect(a, family, 'fields')}</div>
      <div class="grid-2">
        <div>
          <h3>${L('Most requested', 'Am häufigsten angefragt')}</h3>
          <p class="sub">${L(
            `Parties asking for the field, out of ${fmt(askers)} that ask for the ${label}.`,
            `Beteiligte, die das Feld anfragen, von ${fmt(askers)}, die den Nachweis „${label}“ anfragen.`,
          )}${wholes.length
            ? L(
                ` Asking for a whole entry (${wholes.map(([p]) => p).join(', ')}) counts for each of its parts.`,
                ` Wer einen ganzen Eintrag anfragt (${wholes.map(([p]) => p).join(', ')}), zählt bei jedem seiner Teile.`,
              )
            : ''}</p>
          ${hbar(
            claims.slice(0, 25).map((c) => ({
              label: a.claimLabel(c.key),
              code: c.path,
              value: c.rps.size,
              href: claimHref(c.key),
              tip:
                L(
                  `${a.claimLabel(c.key)}: ${fmt(c.rps.size)} of ${fmt(askers)} parties, ${fmt(c.uses)} intended uses`,
                  `${a.claimLabel(c.key)}: ${fmt(c.rps.size)} von ${fmt(askers)} Beteiligten, ${fmt(c.uses)} beabsichtigte Verwendungen`,
                ) + (c.viaWhole.size ? L(`; ${fmt(c.viaWhole.size)} of them by asking for the whole entry`, `; ${fmt(c.viaWhole.size)} davon über den ganzen Eintrag`) : ''),
            })),
            { max: askers },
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
              cols: topClaims.map((c) => ({ label: a.claimLabel(c.key), href: claimHref(c.key) })),
              href: (r, c) => rpHref(rps[r]!.rp.id, topClaims[c]!.key),
              share: (r, c) => (rps[r]!.keys.has(topClaims[c]!.key) ? 0.6 : 0),
              tip: (r, c) => {
                const asks = rps[r]!.keys.has(topClaims[c]!.key);
                const name = rps[r]!.rp.name;
                const field = a.claimLabel(topClaims[c]!.key);
                return asks
                  ? L(`${name} asks for ${field}`, `${name} fragt ${field} an`)
                  : L(`${name} does not ask for ${field}`, `${name} fragt ${field} nicht an`);
              },
            },
            { legend: '' },
          )}
        </div>
      </div>
      <h3>${L('Fields by purpose', 'Felder nach Zweck')}</h3>
      <p class="sub">${L(
        `Row: a purpose category, with the number of parties that ask for the ${label} for it. Cell: share of them that ask for the field for that purpose. Categories come from keywords in the purpose text, one party can count in several; rows with few parties say little.`,
        `Zeile: eine Zweckkategorie mit der Zahl der Beteiligten, die den Nachweis „${label}“ dafür anfragen. Zelle: Anteil davon, der das Feld für diesen Zweck anfragt. Die Kategorien stammen aus Stichwörtern im Zwecktext, ein Beteiligter kann in mehreren zählen; Zeilen mit wenigen Beteiligten sagen wenig aus.`,
      )}</p>
      ${heatmap(shareRows(purposes), { legend: shareLegend })}
      <h3>${L('Fields by sector', 'Felder nach Sektor')}</h3>
      <p class="sub">${L(
        'Row: public sector bodies or private parties that ask for this credential. Cell: share of them that ask for the field. The public sector flag comes from the register and may be wrong for now.',
        'Zeile: öffentliche Stellen oder private Beteiligte, die diesen Nachweis anfragen. Zelle: Anteil davon, der das Feld anfragt. Die Angabe „öffentliche Stelle“ stammt aus dem Register und kann vorerst falsch sein.',
      )}</p>
      ${heatmap(shareRows(sectors), { legend: shareLegend })}
    </section>
    <div class="grid-2">
      <section class="card">
        <h2>${L('Smallest requests', 'Kleinste Anfragen')}</h2>
        ${sorted.slice(0, 8).map((u) => useCard(a, u.rp, u.use, { showRp: true }))}
      </section>
      <section class="card">
        <h2>${L('Largest requests', 'Größte Anfragen')}</h2>
        ${sorted
          .slice(-8)
          .reverse()
          .map((u) => html`<article class="use"><h4>${rpLink(u.rp)} <span class="count">${u.size} ${L('fields', 'Felder')}</span></h4><p class="purpose">${pick(u.use.purpose)}</p></article>`)}
      </section>
    </div>`;
}

export function fieldPage(a: Analytics, key: string): Html {
  const uses = a.usesOfClaim(key);
  if (uses.length === 0) return notFound(L(`The field ${key}`, `Das Feld ${key}`));
  const family = a.claimFamily(key);
  const path = a.claimPath(key);
  const name = a.claimLabel(key);
  const familyLabel = a.familyLabel(family);
  const familyParties = partiesOf(a.usesOfFamily(family)).size;
  const rps = partiesOf(uses);
  const parts = childrenOf(key);
  const whole = Object.keys(CLAIM_PARENTS[family] ?? {}).find((p) => path.startsWith(`${p}/`));
  const viaWhole = whole ? new Set(uses.filter((u) => !u.registered.has(key)).map((u) => u.rp.id)).size : 0;
  const also = a.alsoRequested(key).slice(0, 20);
  const aliases = Object.entries(a.register.claimAliases)
    .filter(([from, to]) => from.startsWith(`${family}|`) && to === path)
    .map(([from]) => from.slice(family.length + 1));
  const familyLink = html`<a href="${familyHref(family)}">${familyLabel}</a>`;
  const partLinks = (parts ?? []).map((k, i) => html`${i ? ', ' : ''}<a href="${claimHref(k)}">${a.claimLabel(k)}</a>`);
  const wholeLink = whole ? html`<a href="${claimHref(`${family}|${whole}`)}">${a.claimLabel(`${family}|${whole}`)}</a>` : '';
  return html`
    ${pageHeader(
      name,
      LH(
        html`A field of the ${familyLink}, registered as <code>${path}</code>.${aliases.length ? ` Also counted under: ${aliases.join(', ')}.` : ''}${
          parts ? html` It holds several fields: ${partLinks}. The statistics count a request for it under each of them.` : ''
        }${viaWhole ? html` ${fmt(viaWhole)} of the parties below get it by asking for the ${wholeLink}.` : ''}`,
        html`Ein Feld des Nachweises ${familyLink}, registriert als <code>${path}</code>.${aliases.length ? ` Zählt auch unter: ${aliases.join(', ')}.` : ''}${
          parts ? html` Es enthält mehrere Felder: ${partLinks}. Die Statistiken zählen eine Anfrage danach bei jedem davon.` : ''
        }${viaWhole ? html` ${fmt(viaWhole)} der Beteiligten unten erhalten es über die Anfrage nach „${wholeLink}“.` : ''}`,
      ),
    )}
    ${statTiles([
      {
        label: L('Requested by', 'Angefragt von'),
        value: rps.size,
        href: route('search', { field: key }),
        note: L(
          `relying parties, ${pct(rps.size / familyParties)} of those asking for the ${familyLabel}`,
          `vertrauenden Beteiligten, ${pct(rps.size / familyParties)} derer, die „${familyLabel}“ anfragen`,
        ),
      },
      { label: L('Intended uses', 'Beabsichtigte Verwendungen'), value: uses.length },
    ])}
    ${figure(
      L('Parties asking for this field also asked for', 'Wer dieses Feld anfragt, fragt auch an'),
      L(
        'Share of the parties asking for this field that ask for the other field in the same intended use',
        'Anteil der Beteiligten mit diesem Feld, die das andere Feld in derselben beabsichtigten Verwendung anfragen',
      ),
      hbar(
        also.map((x) => ({
          label: `${a.claimFamily(x.key) === family ? '' : `${a.familyLabel(a.claimFamily(x.key))}: `}${a.claimLabel(x.key)}`,
          code: a.claimPath(x.key),
          value: x.share,
          href: claimHref(x.key),
          tip: L(
            `${fmt(x.count)} of ${fmt(rps.size)} parties also ask for ${a.claimLabel(x.key)}`,
            `${fmt(x.count)} von ${fmt(rps.size)} Beteiligten fragen auch ${a.claimLabel(x.key)} an`,
          ),
        })),
        { max: 1, format: pct },
      ),
      {
        head: [L('Field', 'Feld'), L('Parties', 'Beteiligte'), L('Share', 'Anteil')],
        rows: also.map((x) => [claimName(a, x.key), x.count, pct(x.share)]),
      },
    )}
    <section class="card">
      <h2>${L(`Intended uses asking for: ${name}`, `Beabsichtigte Verwendungen mit: ${name}`)}</h2>
      <div class="uses">${uses.map((u) => useCard(a, u.rp, u.use, { showRp: true, highlight: key }))}</div>
    </section>
    <p><a href="${route('fields', { family })}">${L(`All fields of the ${familyLabel}`, `Alle Felder des Nachweises „${familyLabel}“`)}</a></p>`;
}

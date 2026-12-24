import { type Received, orNull } from '../lib/api.ts';
import type { FieldStats, FieldsStats, UseView } from '../lib/contract.ts';
import type { Vocabulary } from '../lib/vocabulary.ts';
import { columns, figure, hbar, heatmap, statTiles } from '../ui/charts.ts';
import { type Html, L, LH, fmt, html, pct, pick, route, truncate } from '../ui/dom.ts';
import { type MoreList, moreButton } from '../ui/more.ts';
import { claimHref, claimName, familyHref, notFound, pageHeader, rpHref, rpLink, useCard } from '../ui/parts.ts';
import type { PageModule } from './page.ts';

/** `families` are the credentials somebody asks for, as the answers of the pages with this choice list them. */
export function familySelect(v: Vocabulary, families: string[], current: string, path: string): Html {
  return html`<form class="inline-form" data-nav="${path}"><label class="filter"><span>${L('Credential', 'Nachweis')}</span>
    <select name="family">${families.map((id) => html`<option value="${id}"${id === current ? html` selected` : ''}>${v.familyLabel(id)}</option>`)}</select>
  </label></form>`;
}

export const fieldsPage: PageModule<Received<FieldsStats>> = {
  section: 'fields',
  load: (api, { params }) => api.fields(params.family),
  title: () => L('Fields', 'Felder'),
  render(v, { data }): Html {
    const { family, fields, sizes, parties, askers, columns: columnKeys } = data;
    const label = v.familyLabel(family);
    // The three tables share their columns.
    const cols = columnKeys.map((key) => ({ label: v.claimLabel(key), href: claimHref(key) }));
    const asks = (r: number, c: number) => parties.items[r]!.asks.includes(c);

    // One bar per number of fields: equal steps, so the shape is not an effect of the grouping.
    const histogram = data.histogram.map((value, i) => {
      const n = i + 1;
      return {
        label: `${n}`,
        value,
        tip: L(
          `${fmt(value)} intended uses ask for ${n} ${n === 1 ? 'field' : 'fields'}`,
          `${fmt(value)} beabsichtigte Verwendungen fragen ${n} ${n === 1 ? 'Feld' : 'Felder'} an`,
        ),
      };
    });
    const usesNote = (n: number) => L(`fields, across ${fmt(n)} intended uses`, `Felder, über ${fmt(n)} beabsichtigte Verwendungen`);

    // Rows of parties, each cell the share of the row's parties that ask for the field.
    const shareRows = (rows: { label: string; filter: Record<string, string>; parties: number; counts: number[] }[]) => ({
      rows: rows.map((g) => ({ label: `${g.label} (${fmt(g.parties)})`, href: route('search', { ...g.filter, asks: family }) })),
      cols,
      href: (r: number, c: number) => route('search', { ...rows[r]!.filter, field: columnKeys[c]! }),
      share: (r: number, c: number) => rows[r]!.counts[c]! / rows[r]!.parties,
      tip: (r: number, c: number) => {
        const n = rows[r]!.counts[c]!;
        const of = rows[r]!.parties;
        const field = v.claimLabel(columnKeys[c]!);
        return L(
          `${rows[r]!.label}: ${fmt(n)} of ${fmt(of)} parties ask for ${field} (${pct(n / of)})`,
          `${rows[r]!.label}: ${fmt(n)} von ${fmt(of)} Beteiligten fragen ${field} an (${pct(n / of)})`,
        );
      },
    });
    const purposes = data.byCategory.map((g) => ({ ...g, label: v.categoryLabel(g.category), filter: { category: g.category } }));
    const sectors = data.bySector.map((g) => ({
      ...g,
      label: g.sector === 'public' ? L('Public sector bodies', 'Öffentliche Stellen') : L('Private', 'Privat'),
      filter: { sector: g.sector },
    }));
    const shareLegend = L('Share of the row', 'Anteil der Zeile');
    const wholes = v.wholesOf(family);
    const partiesLeft = parties.total - parties.items.length;

    return html`
      ${pageHeader(
        L('Requested fields', 'Angefragte Felder'),
        L(
          'Which fields relying parties ask for, and how much each intended use asks for. Fields of the mdoc and SD-JWT variants are mapped to one name, so "birth_date" and "birthdate" count together.',
          'Welche Felder vertrauende Beteiligte anfragen und wie viel jede beabsichtigte Verwendung anfragt. Felder der mdoc- und SD-JWT-Varianten sind auf einen Namen abgebildet, „birth_date“ und „birthdate“ zählen also zusammen.',
        ),
      )}
      ${statTiles([
        { label: L('Median fields per intended use', 'Median der Felder je Verwendung'), value: fmt(sizes.all.median), note: usesNote(sizes.all.uses) },
        { label: L('Median, public sector bodies', 'Median, öffentliche Stellen'), value: fmt(sizes.public.median), note: usesNote(sizes.public.uses), href: route('search', { sector: 'public', role: 'verifier' }) },
        { label: L('Median, private', 'Median, Private'), value: fmt(sizes.private.median), note: usesNote(sizes.private.uses), href: route('search', { sector: 'private', role: 'verifier' }) },
        { label: L('Largest request', 'Größte Anfrage'), value: sizes.max, note: L('fields', 'Felder') },
        { label: L('Ask only for an age check', 'Fragen nur eine Altersprüfung an'), value: sizes.ageOnly, note: L('intended uses', 'beabsichtigte Verwendungen') },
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
        <div class="section-head"><h2>${L(`Fields of the ${label}`, `Felder des Nachweises „${label}“`)}</h2>${familySelect(v, data.families, family, 'fields')}</div>
        <div class="grid-2">
          <div>
            <h3>${L('Most requested', 'Am häufigsten angefragt')}</h3>
            <p class="sub">${L(
              `Parties asking for the field, out of ${fmt(askers)} that ask for the ${label}.`,
              `Beteiligte, die das Feld anfragen, von ${fmt(askers)}, die den Nachweis „${label}“ anfragen.`,
            )}${wholes.length
              ? L(
                  ` Asking for a whole entry (${wholes.join(', ')}) counts for each of its parts.`,
                  ` Wer einen ganzen Eintrag anfragt (${wholes.join(', ')}), zählt bei jedem seiner Teile.`,
                )
              : ''}</p>
            ${hbar(
              fields.slice(0, 25).map((c) => ({
                label: v.claimLabel(c.key),
                code: v.claimPath(c.key),
                value: c.parties,
                href: claimHref(c.key),
                tip:
                  L(
                    `${v.claimLabel(c.key)}: ${fmt(c.parties)} of ${fmt(askers)} parties, ${fmt(c.uses)} intended uses`,
                    `${v.claimLabel(c.key)}: ${fmt(c.parties)} von ${fmt(askers)} Beteiligten, ${fmt(c.uses)} beabsichtigte Verwendungen`,
                  ) + (c.viaWhole ? L(`; ${fmt(c.viaWhole)} of them by asking for the whole entry`, `; ${fmt(c.viaWhole)} davon über den ganzen Eintrag`) : ''),
              })),
              { max: askers },
            )}
          </div>
          <div>
            <h3>${L('Who asks for what', 'Wer fragt was an')}</h3>
            <p class="sub">${L(
              `A filled cell: the party asks for the field in at least one intended use. Top ${columnKeys.length} fields.`,
              `Gefüllte Zelle: Der Beteiligte fragt das Feld in mindestens einer beabsichtigten Verwendung an. Die ${columnKeys.length} häufigsten Felder.`,
            )}</p>
            ${heatmap(
              {
                rows: parties.items.map((p) => ({ label: truncate(p.name, 34), href: rpHref(p.id) })),
                cols,
                href: (r, c) => rpHref(parties.items[r]!.id, columnKeys[c]!),
                share: (r, c) => (asks(r, c) ? 0.6 : 0),
                tip: (r, c) => {
                  const name = parties.items[r]!.name;
                  const field = v.claimLabel(columnKeys[c]!);
                  return asks(r, c)
                    ? L(`${name} asks for ${field}`, `${name} fragt ${field} an`)
                    : L(`${name} does not ask for ${field}`, `${name} fragt ${field} nicht an`);
                },
              },
              { legend: '' },
            )}${
              partiesLeft > 0
                ? html`<p class="small muted after-chart">${L('and', 'und')} <a href="${route('search', { asks: family })}">${L(`${fmt(partiesLeft)} more`, `${fmt(partiesLeft)} weitere`)}</a></p>`
                : ''
            }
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
          ${data.smallest.map((u) => useCard(v, u, { showRp: true }))}
        </section>
        <section class="card">
          <h2>${L('Largest requests', 'Größte Anfragen')}</h2>
          ${data.largest.map((u) => html`<article class="use"><h4>${rpLink(u.party)} <span class="count">${u.size} ${L('fields', 'Felder')}</span></h4><p class="purpose">${pick(u.purpose)}</p></article>`)}
        </section>
      </div>`;
  },
};

const useCards = (v: Vocabulary, uses: UseView[], key: string) => html`${uses.map((u) => useCard(v, u, { showRp: true, highlight: key }))}`;

/** The rest of the intended uses that ask for the field. */
const restOfUses: MoreList<UseView> = {
  load: (api, { id }, _arg, slice) => api.uses({ field: id }, slice),
  items: (v, items, { id }) => useCards(v, items, id),
};

export const fieldPage: PageModule<Received<FieldStats> | null> = {
  section: 'fields',
  load: (api, { id }) => orNull(api.field(id)),
  title: (v, _answer, { id }) => v.claimLabel(id),
  lists: { uses: restOfUses },
  render(v, answer, { id: key }): Html {
    if (!answer) return notFound(L(`The field ${key}`, `Das Feld ${key}`));
    const { data, meta } = answer;
    const { family, uses, viaWhole } = data;
    const path = v.claimPath(key);
    const name = v.claimLabel(key);
    const familyLabel = v.familyLabel(family);
    const parts = v.partsOf(key);
    const whole = v.wholeOf(key);
    const aliases = Object.entries(v.claimAliases)
      .filter(([from, to]) => from.startsWith(`${family}|`) && to === path)
      .map(([from]) => from.slice(family.length + 1));
    const familyLink = html`<a href="${familyHref(family)}">${familyLabel}</a>`;
    const partLinks = (parts ?? []).map((k, i) => html`${i ? ', ' : ''}<a href="${claimHref(k)}">${v.claimLabel(k)}</a>`);
    const wholeLink = whole ? html`<a href="${claimHref(whole)}">${v.claimLabel(whole)}</a>` : '';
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
          value: data.parties,
          href: route('search', { field: key }),
          note: L(
            `relying parties, ${pct(data.parties / data.familyParties)} of those asking for the ${familyLabel}`,
            `vertrauenden Beteiligten, ${pct(data.parties / data.familyParties)} derer, die „${familyLabel}“ anfragen`,
          ),
        },
        { label: L('Intended uses', 'Beabsichtigte Verwendungen'), value: uses.total },
      ])}
      ${figure(
        L('Parties asking for this field also asked for', 'Wer dieses Feld anfragt, fragt auch an'),
        L(
          'Share of the parties asking for this field that ask for the other field in the same intended use',
          'Anteil der Beteiligten mit diesem Feld, die das andere Feld in derselben beabsichtigten Verwendung anfragen',
        ),
        hbar(
          data.together.map((x) => ({
            label: `${v.claimFamily(x.key) === family ? '' : `${v.familyLabel(v.claimFamily(x.key))}: `}${v.claimLabel(x.key)}`,
            code: v.claimPath(x.key),
            value: x.parties / data.parties,
            href: claimHref(x.key),
            tip: L(
              `${fmt(x.parties)} of ${fmt(data.parties)} parties also ask for ${v.claimLabel(x.key)}`,
              `${fmt(x.parties)} von ${fmt(data.parties)} Beteiligten fragen auch ${v.claimLabel(x.key)} an`,
            ),
          })),
          { max: 1, format: pct },
        ),
        {
          head: [L('Field', 'Feld'), L('Parties', 'Beteiligte'), L('Share', 'Anteil')],
          rows: data.together.map((x) => [claimName(v, x.key), x.parties, pct(x.parties / data.parties)]),
        },
      )}
      <section class="card">
        <h2>${L(`Intended uses asking for: ${name}`, `Beabsichtigte Verwendungen mit: ${name}`)}</h2>
        <div class="uses">${useCards(v, uses.items, key)}</div>${moreButton('uses', uses, meta.state)}
      </section>
      <p><a href="${route('fields', { family })}">${L(`All fields of the ${familyLabel}`, `Alle Felder des Nachweises „${familyLabel}“`)}</a></p>`;
  },
};

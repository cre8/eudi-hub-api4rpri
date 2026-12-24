import type { Received } from '../lib/api.ts';
import type { OverviewStats } from '../lib/contract.ts';
import type { Vocabulary } from '../lib/vocabulary.ts';
import { columns, figure, hbar, statTiles } from '../ui/charts.ts';
import { type Html, L, LH, date, dateTime, fmt, html, pct, route, shortDate } from '../ui/dom.ts';
import { claimHref } from '../ui/parts.ts';
import { eventList } from './changes.ts';
import type { PageModule } from './page.ts';

const API = 'https://api.eudi-hub.gov.de/transparency/v1/wallet-relying-parties';

export const overviewPage: PageModule<Received<OverviewStats>> = {
  section: '',
  load: (api) => api.overview(),
  title: () => L('Overview', 'Übersicht'),
  render: (v, { data, meta }) => overview(v, data, meta.hubSyncedAt),
};

function overview(v: Vocabulary, data: OverviewStats, syncedAt: string): Html {
  const { roles, requested, topFields } = data;
  const verifiers = roles.verifier + roles.both;
  const categories = data.categories.map((c) => ({ ...c, label: v.categoryLabel(c.id) }));

  // The week of the register state is still running: draw it as unfinished, and never as the busiest.
  const perWeek = data.weeks.map(({ week, uses: value, partial }) => ({
    label: shortDate(week),
    value,
    partial,
    tip: partial
      ? L(`Week of ${date(week)}, still running: ${fmt(value)} intended uses registered so far`, `Woche ab ${date(week)}, läuft noch: bisher ${fmt(value)} beabsichtigte Verwendungen registriert`)
      : L(`Week of ${date(week)}: ${fmt(value)} intended uses registered`, `Woche ab ${date(week)}: ${fmt(value)} beabsichtigte Verwendungen registriert`),
  }));
  const anyPartial = data.weeks.some((w) => w.partial);
  const busiest = perWeek.reduce((best, b, i) => (!b.partial && b.value > (perWeek[best]?.value ?? -1) ? i : best), 0);
  const topFamily = requested[0];
  const apiLink = html`<a href="${API}" target="_blank" rel="noopener noreferrer">${L('public transparency API', 'öffentlichen Transparenz-API')}</a>`;
  const count = html`<em>${fmt(verifiers)}</em>`;

  return html`
    <header class="page-head hero">
      <div>
        <p class="eyebrow">${L('Transparency register · German EUDI Wallet · live register', 'Transparenzregister · Deutsche EUDI-Wallet · Live-Register')}</p>
        <h1 tabindex="-1">${LH(html`${count} organisations are registered to ask wallets for data.`, html`${count} Organisationen sind registriert, um Daten aus Wallets anzufragen.`)}</h1>
      </div>
      <div>
        <p class="lead">${LH(
          html`Who is registered to request or issue credentials, what they ask for and why. Read several times a day from the ${apiLink}, register state of ${dateTime(syncedAt)}. Purposes are declared by the organisations and not verified by the registrar; the public sector flag comes from the legal form stored in ELSTER and may be wrong for now.`,
          html`Wer registriert ist, um Nachweise anzufragen oder auszustellen, was angefragt wird und wozu. Mehrmals täglich gelesen aus der ${apiLink}, Registerstand ${dateTime(syncedAt)}. Die Zwecke geben die Organisationen selbst an, die Registrierungsstelle prüft sie nicht; die Angabe „öffentliche Stelle“ stammt aus der in ELSTER hinterlegten Rechtsform und kann vorerst falsch sein.`,
        )}</p>
        <form class="hero-search" role="search" data-go>
          <label class="visually-hidden" for="hero-q">${L('Search the register', 'Register durchsuchen')}</label>
          <input id="hero-q" type="search" name="q" placeholder="${L('Search organisations, credentials, fields…', 'Organisationen, Nachweise, Felder suchen …')}" autocomplete="off" enterkeyhint="search">
          <kbd aria-hidden="true">/</kbd>
        </form>
      </div>
    </header>
    ${statTiles([
      {
        label: L('Relying parties by role', 'Vertrauende Beteiligte nach Rolle'),
        value: data.parties,
        split: [
          { label: L('Request only', 'Fragen nur an'), value: roles.verifier, color: 'var(--accent)', href: route('search', { role: 'verifier-only' }) },
          { label: L('Request and issue', 'Fragen an und stellen aus'), value: roles.both, color: 'var(--tone-party)', href: route('search', { role: 'both' }) },
          { label: L('Issue only', 'Stellen nur aus'), value: roles.issuer, color: 'var(--tone-issue)', href: route('search', { role: 'issuer-only' }) },
          { label: L('Nothing declared yet', 'Noch nichts angegeben'), value: roles.none, color: 'var(--column)', href: route('search', { role: 'none' }) },
        ],
      },
      {
        label: L('Public sector bodies', 'Öffentliche Stellen'),
        value: data.publicParties,
        note: L(`${pct(data.publicParties / Math.max(1, data.parties))} of all parties`, `${pct(data.publicParties / Math.max(1, data.parties))} aller Beteiligten`),
        href: route('search', { sector: 'public' }),
      },
      {
        label: L('Intended uses', 'Beabsichtigte Verwendungen'),
        value: data.uses,
        delta: data.usesLast7Days > 0 ? L(`+${fmt(data.usesLast7Days)} in 7 days`, `+${fmt(data.usesLast7Days)} in 7 Tagen`) : undefined,
        note: L(`purposes declared by ${fmt(verifiers)} organisations`, `Zwecke, angegeben von ${fmt(verifiers)} Organisationen`),
        href: route('fields'),
        noteHref: route('search', { role: 'verifier' }),
      },
      {
        label: L('Credential kinds', 'Arten von Nachweisen'),
        value: data.credentialKinds,
        note: topFamily
          ? L(
              `${v.familyLabel(topFamily.id)} is asked for by ${fmt(topFamily.requestedBy)} of ${fmt(verifiers)}`,
              `${v.familyLabel(topFamily.id)} fragen ${fmt(topFamily.requestedBy)} von ${fmt(verifiers)} an`,
            )
          : undefined,
        href: route('credentials'),
        noteHref: topFamily ? route('search', { asks: topFamily.id }) : undefined,
      },
    ])}
    <div class="grid-2">
      ${topFamily
        ? figure(
            L(`What is asked from the ${v.familyLabel(topFamily.id)}`, `Was aus dem Nachweis „${v.familyLabel(topFamily.id)}“ angefragt wird`),
            L(
              `Parties asking for each field, out of ${fmt(topFamily.requestedBy)} that ask for this credential. The ten most requested fields.`,
              `Beteiligte, die das Feld anfragen, von ${fmt(topFamily.requestedBy)}, die diesen Nachweis anfragen. Die zehn häufigsten Felder.`,
            ),
            html`${hbar(
              topFields.map((c) => ({
                label: v.claimLabel(c.key),
                value: c.parties,
                href: claimHref(c.key),
                tip: L(
                  `${v.claimLabel(c.key)} (${v.claimPath(c.key)}): ${fmt(c.parties)} of ${fmt(topFamily.requestedBy)} parties`,
                  `${v.claimLabel(c.key)} (${v.claimPath(c.key)}): ${fmt(c.parties)} von ${fmt(topFamily.requestedBy)} Beteiligten`,
                ),
              })),
              { max: topFamily.requestedBy },
            )}
            <p class="sub after-chart">${L('Other credentials asked for:', 'Weitere angefragte Nachweise:')} ${requested.slice(1).map(
              (f, i) => html`${i ? ', ' : ''}<a href="${route('search', { asks: f.id })}">${v.familyLabel(f.id)}</a> (${fmt(f.requestedBy)})`,
            )}${requested.length < 2 ? L('none', 'keine') : ''}. <a href="${route('fields')}">${L('All fields', 'Alle Felder')} →</a></p>`,
            {
              head: [L('Field', 'Feld'), L('Registered name', 'Registrierter Name'), L('Parties', 'Beteiligte')],
              rows: topFields.map((c) => [v.claimLabel(c.key), html`<code>${v.claimPath(c.key)}</code>`, c.parties]),
            },
          )
        : ''}
      ${figure(
        L('What the credentials are used for', 'Wofür die Nachweise verwendet werden'),
        L(
          'Parties with at least one intended use in the purpose category. Sorted by keywords in the purpose text, one party can count in several.',
          'Beteiligte mit mindestens einer beabsichtigten Verwendung in der Zweckkategorie. Nach Stichwörtern im Zwecktext sortiert, ein Beteiligter kann in mehreren zählen.',
        ),
        hbar(
          categories.map((c) => ({
            label: c.label,
            value: c.parties,
            href: route('search', { category: c.id }),
            tip: L(`${c.label}: ${fmt(c.parties)} of ${fmt(verifiers)} parties that request credentials`, `${c.label}: ${fmt(c.parties)} von ${fmt(verifiers)} Beteiligten, die Nachweise anfragen`),
          })),
        ),
        { head: [L('Category', 'Kategorie'), L('Parties', 'Beteiligte')], rows: categories.map((c) => [c.label, c.parties]) },
      )}
    </div>
    ${figure(
      L('Intended uses registered per week', 'Registrierte beabsichtigte Verwendungen je Woche'),
      L('By the creation date the register gives each intended use.', 'Nach dem Erstellungsdatum, das das Register je Verwendung angibt.') +
        (anyPartial ? L(' The hatched week is still running.', ' Die schraffierte Woche läuft noch.') : ''),
      columns(perWeek, { highlight: busiest }),
      { head: [L('Week of', 'Woche ab'), L('Intended uses', 'Beabsichtigte Verwendungen')], rows: data.weeks.map((w) => [`${date(w.week)}${w.partial ? L(' (still running)', ' (läuft noch)') : ''}`, w.uses]) },
    )}
    <section class="card">
      <h2>${L('Latest activity', 'Letzte Aktivitäten')}</h2>
      ${eventList(v, data.latestEvents)}
      <p class="more-link"><a href="${route('changes')}">${L(`All ${fmt(data.totalEvents)} changes`, `Alle ${fmt(data.totalEvents)} Änderungen`)} →</a></p>
    </section>`;
}

import { type Analytics, rolesOf, weekOf, weeksBetween } from '../lib/analytics.ts';
import { CATEGORIES, OTHER_CATEGORY } from '../lib/categories.ts';
import { columns, figure, hbar, statTiles } from '../ui/charts.ts';
import { type Html, L, LH, date, dateTime, fmt, html, pct, route, shortDate } from '../ui/dom.ts';
import { catLabel, claimHref } from '../ui/parts.ts';
import { eventList } from './changes.ts';

const API = 'https://api.eudi-hub.gov.de/transparency/v1/wallet-relying-parties';

export function overviewPage(a: Analytics): Html {
  const roles = { verifier: 0, issuer: 0, both: 0, none: 0 };
  for (const rp of a.rps) roles[rolesOf(rp)]++;
  const verifiers = roles.verifier + roles.both;
  const issuers = roles.issuer + roles.both;
  const families = a.familiesByDemand().filter((f) => f.requestedBy.size > 0);

  const categoryCounts = [...CATEGORIES, OTHER_CATEGORY]
    .map((c) => ({ id: c.id, label: catLabel(c.id), n: new Set(a.uses.filter((u) => u.use.categories.includes(c.id)).map((u) => u.rp.id)).size }))
    .filter((x) => x.n > 0)
    .sort((x, y) => y.n - x.n);

  const created = a.uses.map((u) => u.use.createdAt).sort();
  const weeks = created.length > 0 ? weeksBetween(created[0]!, a.register.syncedAt) : [];
  // The week of the last crawl is still running: draw it as unfinished, and never as the busiest.
  const weekEnds = (w: string) => new Date(Date.parse(w) + 7 * 864e5).toISOString();
  const perWeek = weeks.map((w) => {
    const value = created.filter((c) => weekOf(c) === w).length;
    const partial = weekEnds(w) > a.register.syncedAt;
    return {
      label: shortDate(w),
      value,
      partial,
      tip: partial
        ? L(`Week of ${date(w)}, still running: ${fmt(value)} intended uses registered so far`, `Woche ab ${date(w)}, läuft noch: bisher ${fmt(value)} beabsichtigte Verwendungen registriert`)
        : L(`Week of ${date(w)}: ${fmt(value)} intended uses registered`, `Woche ab ${date(w)}: ${fmt(value)} beabsichtigte Verwendungen registriert`),
    };
  });
  const anyPartial = perWeek.some((b) => b.partial);
  const topFields = families[0] ? a.claimStats(families[0].family.id).slice(0, 10) : [];
  const busiest = perWeek.reduce((best, b, i) => (!b.partial && b.value > (perWeek[best]?.value ?? -1) ? i : best), 0);
  const weekAgo = new Date(Date.parse(a.register.syncedAt) - 7 * 864e5).toISOString();
  const lastSevenDays = created.filter((c) => c > weekAgo).length;
  const topFamily = families[0];
  const publicCount = a.rps.filter((r) => r.isPublic).length;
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
          html`Who is registered to request or issue credentials, what they ask for and why. Read nightly from the ${apiLink}, register state of ${dateTime(a.register.syncedAt)}. Purposes are declared by the organisations and not verified by the registrar; the public sector flag comes from the legal form stored in ELSTER and may be wrong for now.`,
          html`Wer registriert ist, um Nachweise anzufragen oder auszustellen, was angefragt wird und wozu. Nächtlich gelesen aus der ${apiLink}, Registerstand ${dateTime(a.register.syncedAt)}. Die Zwecke geben die Organisationen selbst an, die Registrierungsstelle prüft sie nicht; die Angabe „öffentliche Stelle“ stammt aus der in ELSTER hinterlegten Rechtsform und kann vorerst falsch sein.`,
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
        value: a.rps.length,
        split: [
          { label: L('Request only', 'Fragen nur an'), value: roles.verifier, color: 'var(--accent)', href: route('search', { role: 'verifier-only' }) },
          { label: L('Request and issue', 'Fragen an und stellen aus'), value: roles.both, color: 'var(--tone-party)', href: route('search', { role: 'both' }) },
          { label: L('Issue only', 'Stellen nur aus'), value: roles.issuer, color: 'var(--tone-issue)', href: route('search', { role: 'issuer-only' }) },
          { label: L('Nothing declared yet', 'Noch nichts angegeben'), value: roles.none, color: 'var(--column)', href: route('search', { role: 'none' }) },
        ],
      },
      {
        label: L('Public sector bodies', 'Öffentliche Stellen'),
        value: publicCount,
        note: L(`${pct(publicCount / Math.max(1, a.rps.length))} of all parties`, `${pct(publicCount / Math.max(1, a.rps.length))} aller Beteiligten`),
        href: route('search', { sector: 'public' }),
      },
      {
        label: L('Intended uses', 'Beabsichtigte Verwendungen'),
        value: a.uses.length,
        delta: lastSevenDays > 0 ? L(`+${fmt(lastSevenDays)} in 7 days`, `+${fmt(lastSevenDays)} in 7 Tagen`) : undefined,
        note: L(`purposes declared by ${fmt(verifiers)} organisations`, `Zwecke, angegeben von ${fmt(verifiers)} Organisationen`),
        href: route('fields'),
        noteHref: route('search', { role: 'verifier' }),
      },
      {
        label: L('Credential kinds', 'Arten von Nachweisen'),
        value: a.families.size,
        note: topFamily
          ? L(
              `${a.familyLabel(topFamily.family.id)} is asked for by ${fmt(topFamily.requestedBy.size)} of ${fmt(verifiers)}`,
              `${a.familyLabel(topFamily.family.id)} fragen ${fmt(topFamily.requestedBy.size)} von ${fmt(verifiers)} an`,
            )
          : undefined,
        href: route('credentials'),
        noteHref: topFamily ? route('search', { asks: topFamily.family.id }) : undefined,
      },
    ])}
    <div class="grid-2">
      ${topFamily
        ? figure(
            L(`What is asked from the ${a.familyLabel(topFamily.family.id)}`, `Was aus dem Nachweis „${a.familyLabel(topFamily.family.id)}“ angefragt wird`),
            L(
              `Parties asking for each field, out of ${fmt(topFamily.requestedBy.size)} that ask for this credential. The ten most requested fields.`,
              `Beteiligte, die das Feld anfragen, von ${fmt(topFamily.requestedBy.size)}, die diesen Nachweis anfragen. Die zehn häufigsten Felder.`,
            ),
            html`${hbar(
              topFields.map((c) => ({
                label: a.claimLabel(c.key),
                value: c.rps.size,
                href: claimHref(c.key),
                tip: L(
                  `${a.claimLabel(c.key)} (${c.path}): ${fmt(c.rps.size)} of ${fmt(topFamily.requestedBy.size)} parties`,
                  `${a.claimLabel(c.key)} (${c.path}): ${fmt(c.rps.size)} von ${fmt(topFamily.requestedBy.size)} Beteiligten`,
                ),
              })),
              { max: topFamily.requestedBy.size },
            )}
            <p class="sub after-chart">${L('Other credentials asked for:', 'Weitere angefragte Nachweise:')} ${families.slice(1).map(
              (f, i) => html`${i ? ', ' : ''}<a href="${route('search', { asks: f.family.id })}">${a.familyLabel(f.family.id)}</a> (${fmt(f.requestedBy.size)})`,
            )}${families.length < 2 ? L('none', 'keine') : ''}. <a href="${route('fields')}">${L('All fields', 'Alle Felder')} →</a></p>`,
            {
              head: [L('Field', 'Feld'), L('Registered name', 'Registrierter Name'), L('Parties', 'Beteiligte')],
              rows: topFields.map((c) => [a.claimLabel(c.key), html`<code>${c.path}</code>`, c.rps.size]),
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
          categoryCounts.map((c) => ({
            label: c.label,
            value: c.n,
            href: route('search', { category: c.id }),
            tip: L(`${c.label}: ${fmt(c.n)} of ${fmt(verifiers)} parties that request credentials`, `${c.label}: ${fmt(c.n)} von ${fmt(verifiers)} Beteiligten, die Nachweise anfragen`),
          })),
        ),
        { head: [L('Category', 'Kategorie'), L('Parties', 'Beteiligte')], rows: categoryCounts.map((c) => [c.label, c.n]) },
      )}
    </div>
    ${figure(
      L('Intended uses registered per week', 'Registrierte beabsichtigte Verwendungen je Woche'),
      L('By the creation date the register gives each intended use.', 'Nach dem Erstellungsdatum, das das Register je Verwendung angibt.') +
        (anyPartial ? L(' The hatched week is still running.', ' Die schraffierte Woche läuft noch.') : ''),
      columns(perWeek, { highlight: busiest }),
      { head: [L('Week of', 'Woche ab'), L('Intended uses', 'Beabsichtigte Verwendungen')], rows: perWeek.map((b, i) => [`${date(weeks[i])}${b.partial ? L(' (still running)', ' (läuft noch)') : ''}`, b.value]) },
    )}
    <section class="card">
      <h2>${L('Latest activity', 'Letzte Aktivitäten')}</h2>
      ${eventList(a, a.register.events.filter((e) => e.at <= a.register.syncedAt).slice(0, 12))}
      <p class="more-link"><a href="${route('changes')}">${L(`All ${fmt(a.register.events.length)} changes`, `Alle ${fmt(a.register.events.length)} Änderungen`)} →</a></p>
    </section>`;
}

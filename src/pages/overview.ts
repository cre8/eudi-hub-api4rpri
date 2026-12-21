import { type Analytics, rolesOf, weekOf, weeksBetween } from '../lib/analytics.ts';
import { CATEGORIES, OTHER_CATEGORY } from '../lib/categories.ts';
import { columns, figure, hbar, statTiles } from '../ui/charts.ts';
import { type Html, L, LH, date, fmt, html, pct, route, shortDate } from '../ui/dom.ts';
import { catLabel, familyHref } from '../ui/parts.ts';
import { eventList } from './changes.ts';

const API = 'https://api.eudi-hub.gov.de/transparency/v1/wallet-relying-parties';

export function overviewPage(a: Analytics): Html {
  const roles = { verifier: 0, issuer: 0, both: 0, none: 0 };
  for (const rp of a.rps) roles[rolesOf(rp)]++;
  const verifiers = roles.verifier + roles.both;
  const issuers = roles.issuer + roles.both;
  const families = a.familiesByDemand().filter((f) => f.requestedBy.size > 0);

  const categoryCounts = [...CATEGORIES, OTHER_CATEGORY]
    .map((c) => ({ id: c.id, label: catLabel(c.id), n: a.uses.filter((u) => u.use.categories.includes(c.id)).length }))
    .filter((x) => x.n > 0)
    .sort((x, y) => y.n - x.n);

  const created = a.uses.map((u) => u.use.createdAt).sort();
  const weeks = created.length > 0 ? weeksBetween(created[0]!, a.register.syncedAt) : [];
  const perWeek = weeks.map((w) => {
    const value = created.filter((c) => weekOf(c) === w).length;
    return {
      label: shortDate(w),
      value,
      tip: L(`Week of ${date(w)}: ${fmt(value)} intended uses registered`, `Woche ab ${date(w)}: ${fmt(value)} beabsichtigte Verwendungen registriert`),
    };
  });
  const busiest = perWeek.reduce((best, b, i) => (b.value > (perWeek[best]?.value ?? -1) ? i : best), 0);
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
          html`Who is registered to request or issue credentials, what they ask for and why. Read nightly from the ${apiLink}, register state of ${date(a.register.syncedAt)}. Purposes are declared by the organisations and not verified by the registrar; the public sector flag comes from the legal form stored in ELSTER and may be wrong for now.`,
          html`Wer registriert ist, um Nachweise anzufragen oder auszustellen, was angefragt wird und wozu. Nächtlich gelesen aus der ${apiLink}, Registerstand ${date(a.register.syncedAt)}. Die Zwecke geben die Organisationen selbst an, die Registrierungsstelle prüft sie nicht; die Angabe „öffentliche Stelle“ stammt aus der in ELSTER hinterlegten Rechtsform und kann vorerst falsch sein.`,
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
          { label: L('Request only', 'Fragen nur an'), value: roles.verifier, color: 'var(--accent)' },
          { label: L('Request and issue', 'Fragen an und stellen aus'), value: roles.both, color: 'var(--tone-party)' },
          { label: L('Issue only', 'Stellen nur aus'), value: roles.issuer, color: 'var(--tone-issue)' },
          { label: L('Nothing declared yet', 'Noch nichts angegeben'), value: roles.none, color: 'var(--column)' },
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
        note: L('purposes with the credentials they ask for', 'Zwecke mit den angefragten Nachweisen'),
        href: route('fields'),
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
      },
    ])}
    <div class="grid-2">
      ${figure(
        L('Most requested credentials', 'Am häufigsten angefragte Nachweise'),
        L('Relying parties that ask for each kind of credential in at least one intended use', 'Vertrauende Beteiligte, die den Nachweis in mindestens einer beabsichtigten Verwendung anfragen'),
        hbar(
          families.map((f) => ({
            label: a.familyLabel(f.family.id),
            value: f.requestedBy.size,
            href: familyHref(f.family.id),
            tip: L(
              `${a.familyLabel(f.family.id)}: requested by ${fmt(f.requestedBy.size)} parties in ${fmt(f.uses)} intended uses`,
              `${a.familyLabel(f.family.id)}: angefragt von ${fmt(f.requestedBy.size)} Beteiligten in ${fmt(f.uses)} beabsichtigten Verwendungen`,
            ),
          })),
        ),
        {
          head: [L('Credential', 'Nachweis'), L('Parties', 'Beteiligte'), L('Intended uses', 'Beabsichtigte Verwendungen'), L('Issuers', 'Aussteller')],
          rows: families.map((f) => [a.familyLabel(f.family.id), f.requestedBy.size, f.uses, f.providedBy.size]),
        },
      )}
      ${figure(
        L('What the credentials are used for', 'Wofür die Nachweise verwendet werden'),
        L(
          'Intended uses per purpose category. Sorted by keywords in the purpose text, one use can count in several.',
          'Beabsichtigte Verwendungen je Zweckkategorie. Nach Stichwörtern im Zwecktext sortiert, eine Verwendung kann in mehreren zählen.',
        ),
        hbar(
          categoryCounts.map((c) => ({
            label: c.label,
            value: c.n,
            href: route('search', { category: c.id }),
            tip: L(`${c.label}: ${fmt(c.n)} of ${fmt(a.uses.length)} intended uses`, `${c.label}: ${fmt(c.n)} von ${fmt(a.uses.length)} beabsichtigten Verwendungen`),
          })),
        ),
        { head: [L('Category', 'Kategorie'), L('Intended uses', 'Beabsichtigte Verwendungen')], rows: categoryCounts.map((c) => [c.label, c.n]) },
      )}
    </div>
    ${figure(
      L('Intended uses registered per week', 'Registrierte beabsichtigte Verwendungen je Woche'),
      L('By the creation date the register gives each intended use', 'Nach dem Erstellungsdatum, das das Register je Verwendung angibt'),
      columns(perWeek, { highlight: busiest }),
      { head: [L('Week of', 'Woche ab'), L('Intended uses', 'Beabsichtigte Verwendungen')], rows: perWeek.map((b, i) => [date(weeks[i]), b.value]) },
    )}
    <section class="card">
      <h2>${L('Latest activity', 'Letzte Aktivitäten')}</h2>
      ${eventList(a, a.register.events.slice(0, 12))}
      <p class="more-link"><a href="${route('changes')}">${L(`All ${fmt(a.register.events.length)} changes`, `Alle ${fmt(a.register.events.length)} Änderungen`)} →</a></p>
    </section>`;
}

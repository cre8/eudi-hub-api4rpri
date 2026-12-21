import { type Analytics, rolesOf, weekOf, weeksBetween } from '../lib/analytics.ts';
import { CATEGORIES, OTHER_CATEGORY } from '../lib/categories.ts';
import { columns, figure, hbar, statTiles } from '../ui/charts.ts';
import { type Html, L, LH, date, fmt, html, route, shortDate } from '../ui/dom.ts';
import { catLabel, familyHref, pageHeader } from '../ui/parts.ts';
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
  const apiLink = html`<a href="${API}" target="_blank" rel="noopener noreferrer">${L('public transparency API', 'öffentlichen Transparenz-API')}</a>`;

  return html`
    ${pageHeader(
      L('EUDI Hub transparency register', 'Transparenzregister des EUDI Hub'),
      LH(
        html`Who is registered to request or issue credentials for the German EUDI Wallet, what they ask for and why. Read from the ${apiLink}, register state of ${date(a.register.syncedAt)}. The API lists the live register only, never the sandbox. Purposes are declared by the organisations and not verified by the registrar; the public sector flag is derived from the legal form stored in ELSTER and may be wrong for now.`,
        html`Wer für die deutsche EUDI-Wallet registriert ist, um Nachweise anzufragen oder auszustellen, was angefragt wird und wozu. Gelesen aus der ${apiLink}, Registerstand ${date(a.register.syncedAt)}. Die API zeigt nur das Live-Register, nie die Sandbox. Die Zwecke geben die Organisationen selbst an, die Registrierungsstelle prüft sie nicht; die Angabe „öffentliche Stelle“ wird aus der in ELSTER hinterlegten Rechtsform abgeleitet und kann vorerst falsch sein.`,
      ),
    )}
    ${statTiles([
      { label: L('Registered relying parties', 'Registrierte vertrauende Beteiligte'), value: a.rps.length, note: L(`${fmt(a.rps.filter((r) => r.isPublic).length)} public sector bodies`, `davon ${fmt(a.rps.filter((r) => r.isPublic).length)} öffentliche Stellen`), href: route('search') },
      { label: L('Request credentials', 'Fragen Nachweise an'), value: verifiers, note: L(`${fmt(roles.both)} of them also issue`, `${fmt(roles.both)} davon stellen auch aus`), href: route('search', { role: 'verifier' }) },
      { label: L('Issue attestations', 'Stellen Nachweise aus'), value: issuers, href: route('search', { role: 'issuer' }) },
      { label: L('Nothing declared yet', 'Noch nichts angegeben'), value: roles.none, href: route('search', { role: 'none' }) },
      { label: L('Intended uses', 'Beabsichtigte Verwendungen'), value: a.uses.length, note: L('purposes with the credentials they ask for', 'Zwecke mit den angefragten Nachweisen'), href: route('fields') },
      { label: L('Credential kinds', 'Arten von Nachweisen'), value: a.families.size, href: route('credentials') },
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
      columns(perWeek),
      { head: [L('Week of', 'Woche ab'), L('Intended uses', 'Beabsichtigte Verwendungen')], rows: perWeek.map((b, i) => [date(weeks[i]), b.value]) },
    )}
    <section class="card">
      <h2>${L('Latest activity', 'Letzte Aktivitäten')}</h2>
      ${eventList(a, a.register.events.slice(0, 12))}
      <p><a href="${route('changes')}">${L('All changes', 'Alle Änderungen')}</a></p>
    </section>`;
}

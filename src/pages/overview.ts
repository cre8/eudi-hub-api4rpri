import { type Analytics, rolesOf, weekOf, weeksBetween } from '../lib/analytics.ts';
import { CATEGORIES, OTHER_CATEGORY } from '../lib/categories.ts';
import { columns, figure, hbar, statTiles } from '../ui/charts.ts';
import { type Html, date, fmt, html, route } from '../ui/dom.ts';
import { familyHref, pageHeader } from '../ui/parts.ts';
import { eventList } from './changes.ts';

export function overviewPage(a: Analytics): Html {
  const roles = { verifier: 0, issuer: 0, both: 0, none: 0 };
  for (const rp of a.rps) roles[rolesOf(rp)]++;
  const verifiers = roles.verifier + roles.both;
  const issuers = roles.issuer + roles.both;
  const families = a.familiesByDemand().filter((f) => f.requestedBy.size > 0);

  const categoryCounts = [...CATEGORIES, OTHER_CATEGORY]
    .map((c) => ({ c, n: a.uses.filter((u) => u.use.categories.includes(c.id)).length }))
    .filter((x) => x.n > 0)
    .sort((x, y) => y.n - x.n);

  const created = a.uses.map((u) => u.use.createdAt).sort();
  const weeks = created.length > 0 ? weeksBetween(created[0]!, a.register.syncedAt) : [];
  const perWeek = weeks.map((w) => ({
    label: new Date(w).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
    value: created.filter((c) => weekOf(c) === w).length,
    tip: '',
  }));
  perWeek.forEach((b, i) => (b.tip = `Week of ${date(weeks[i])}: ${fmt(b.value)} intended uses registered`));

  return html`
    ${pageHeader('EUDI Hub transparency register', html`Who is registered to request or issue credentials for the German EUDI Wallet, what they ask for and why. Read from the <a href="https://api.eudi-hub.gov.de/transparency/v1/wallet-relying-parties" target="_blank" rel="noopener noreferrer">public transparency API</a>, register state of ${date(a.register.syncedAt)}. The API lists the live register only, never the sandbox. Purposes are declared by the organisations and not verified by the registrar; the public sector flag is derived from the legal form stored in ELSTER and may be wrong for now.`)}
    ${statTiles([
      { label: 'Registered relying parties', value: a.rps.length, note: `${fmt(a.rps.filter((r) => r.isPublic).length)} public sector bodies`, href: route('search') },
      { label: 'Request credentials', value: verifiers, note: `${fmt(roles.both)} of them also issue`, href: route('search', { role: 'verifier' }) },
      { label: 'Issue attestations', value: issuers, href: route('search', { role: 'issuer' }) },
      { label: 'Nothing declared yet', value: roles.none, href: route('search', { role: 'none' }) },
      { label: 'Intended uses', value: a.uses.length, note: 'purposes with the credentials they ask for', href: route('fields') },
      { label: 'Credential kinds', value: [...a.families.values()].length, href: route('credentials') },
    ])}
    <div class="grid-2">
      ${figure(
        'Most requested credentials',
        'Relying parties that ask for each kind of credential in at least one intended use',
        hbar(
          families.map((f) => ({
            label: f.family.label,
            value: f.requestedBy.size,
            href: familyHref(f.family.id),
            tip: `${f.family.label}: requested by ${fmt(f.requestedBy.size)} parties in ${fmt(f.uses)} intended uses`,
          })),
        ),
        {
          head: ['Credential', 'Parties', 'Intended uses', 'Issuers'],
          rows: families.map((f) => [f.family.label, f.requestedBy.size, f.uses, f.providedBy.size]),
        },
      )}
      ${figure(
        'What the credentials are used for',
        'Intended uses per purpose category. Sorted by keywords in the purpose text, one use can count in several.',
        hbar(
          categoryCounts.map(({ c, n }) => ({
            label: c.label,
            value: n,
            href: route('search', { category: c.id }),
            tip: `${c.label}: ${fmt(n)} of ${fmt(a.uses.length)} intended uses`,
          })),
        ),
        { head: ['Category', 'Intended uses'], rows: categoryCounts.map(({ c, n }) => [c.label, n]) },
      )}
    </div>
    ${figure(
      'Intended uses registered per week',
      'By the creation date the register gives each intended use',
      columns(perWeek),
      { head: ['Week of', 'Intended uses'], rows: perWeek.map((b, i) => [date(weeks[i]), b.value]) },
    )}
    <section class="card">
      <h2>Latest activity</h2>
      ${eventList(a, a.register.events.slice(0, 12))}
      <p><a href="${route('changes')}">All changes</a></p>
    </section>`;
}

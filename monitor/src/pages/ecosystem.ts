import type { Received } from '../lib/api.ts';
import type { EcosystemStats } from '../lib/contract.ts';
import type { Vocabulary } from '../lib/vocabulary.ts';
import { columns, dataTable, figure, hbar, pairedBars, statTiles } from '../ui/charts.ts';
import { type Html, L, LH, date, fmt, html, locale, pct, plural, route } from '../ui/dom.ts';
import { ecosystemChart } from '../ui/graph.ts';
import { certKindLabel, familyHref, pageHeader, partyLinks, roleLabel, rpLink } from '../ui/parts.ts';
import type { PageModule } from './page.ts';

const monthLabel = (ym: string, long = false) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(locale(), { month: long ? 'long' : 'short', year: long ? 'numeric' : '2-digit', timeZone: 'UTC' });

type FamilyRow = EcosystemStats['families'][number];
type CertificateKind = EcosystemStats['certificates']['kinds'][number];

const issuersOf = (f: FamilyRow) => partyLinks(f.issuers, route('search', { issues: f.id }));
const askersOf = (f: FamilyRow) => partyLinks(f.askers, route('search', { asks: f.id }));

const certTile = ({ kind, total, valid, revoked }: CertificateKind) => ({
  label: L(`${certKindLabel(kind)}s, valid`, `${certKindLabel(kind)}e, gültig`),
  value: valid,
  note: L(
    `${fmt(revoked)} of ${fmt(total)} issued were revoked (${pct(revoked / Math.max(1, total))})`,
    `${fmt(revoked)} von ${fmt(total)} ausgestellten wurden widerrufen (${pct(revoked / Math.max(1, total))})`,
  ),
});

function page(v: Vocabulary, stats: EcosystemStats): Html {
  const { families, authorities, roles, mismatched, certificates } = stats;
  const { unlinked } = stats.graph;
  const { revoked, unspecified, reasons, firstExpiry, expiring } = certificates;
  const demandOnly = families.filter((f) => f.requestedBy > 0 && f.providedBy === 0);
  const supplyOnly = families.filter((f) => f.providedBy > 0 && f.requestedBy === 0);
  const none = L('None given', 'Keine angegeben');

  // When the valid certificates run out, month by month.
  const expiry = certificates.expiry.map(({ month, certificates: n }) => ({
    label: monthLabel(month),
    value: n,
    tip: L(`${monthLabel(month, true)}: ${plural(n, 'valid certificate expires', 'valid certificates expire')}`, `${monthLabel(month, true)}: ${plural(n, 'gültiges Zertifikat läuft ab', 'gültige Zertifikate laufen ab')}`),
  }));

  return html`
    ${pageHeader(
      L('Ecosystem', 'Ökosystem'),
      L(
        'Supply and demand between issuers and relying parties, who supervises whom, and the certificates behind the registrations.',
        'Angebot und Nachfrage zwischen Ausstellern und vertrauenden Beteiligten, wer wen beaufsichtigt und die Zertifikate hinter den Registrierungen.',
      ),
    )}
    ${figure(
      L('Supply and demand per credential', 'Angebot und Nachfrage je Nachweis'),
      L(
        'Registered parties that declare to issue each credential, and parties that ask for it. Both on the same scale.',
        'Registrierte Beteiligte, die den Nachweis auszustellen angeben, und Beteiligte, die ihn anfragen. Beide im selben Maßstab.',
      ),
      pairedBars(
        families.map((f) => ({
          label: v.familyLabel(f.id),
          href: familyHref(f.id),
          a: f.providedBy,
          b: f.requestedBy,
          hrefA: route('search', { issues: f.id }),
          hrefB: route('search', { asks: f.id }),
          tipA: L(`${v.familyLabel(f.id)}: issued by ${fmt(f.providedBy)} parties`, `${v.familyLabel(f.id)}: ausgestellt von ${fmt(f.providedBy)} Beteiligten`),
          tipB: L(
            `${v.familyLabel(f.id)}: asked for by ${fmt(f.requestedBy)} parties in ${fmt(f.uses)} intended uses`,
            `${v.familyLabel(f.id)}: angefragt von ${fmt(f.requestedBy)} Beteiligten in ${fmt(f.uses)} beabsichtigten Verwendungen`,
          ),
          tip: L(
            `${v.familyLabel(f.id)}: issued by ${fmt(f.providedBy)}, asked for by ${fmt(f.requestedBy)} parties in ${fmt(f.uses)} intended uses`,
            `${v.familyLabel(f.id)}: ausgestellt von ${fmt(f.providedBy)}, angefragt von ${fmt(f.requestedBy)} Beteiligten in ${fmt(f.uses)} beabsichtigten Verwendungen`,
          ),
        })),
        { a: L('Issued by', 'Ausgestellt von'), b: L('Asked for by', 'Angefragt von') },
      ),
      {
        head: [L('Credential', 'Nachweis'), L('Issued by', 'Ausgestellt von'), L('Requested by', 'Angefragt von'), L('Intended uses', 'Beabsichtigte Verwendungen')],
        rows: families.map((f) => [html`<a href="${familyHref(f.id)}">${v.familyLabel(f.id)}</a>`, f.providedBy, f.requestedBy, f.uses]),
      },
    )}
    ${figure(
      L('Who issues what, and who asks for it', 'Wer was ausstellt und wer es anfragt'),
      L(
        'Each line connects a party with a credential it declares to issue or to ask for. A party that does both is on both sides. Point at a name to follow its connections.',
        'Jede Linie verbindet einen Beteiligten mit einem Nachweis, den er auszustellen oder anzufragen angibt. Wer beides tut, steht auf beiden Seiten. Zeigen Sie auf einen Namen, um seinen Verbindungen zu folgen.',
      ),
      html`${ecosystemChart(v, stats)}${unlinked.total
        ? html`<p class="small muted after-chart">${plural(unlinked.total, L('party names', 'Beteiligter nennt'), L('parties name', 'Beteiligte nennen'))} ${L('no credential and', 'keinen Nachweis und')} ${unlinked.total === 1 ? L('is', 'fehlt') : L('are', 'fehlen')} ${L('not shown', 'hier')}: ${partyLinks(unlinked, route('search', { role: 'none' }))}</p>`
        : ''}`,
      {
        head: [L('Credential', 'Nachweis'), L('Issued by', 'Ausgestellt von'), L('Requested by', 'Angefragt von')],
        rows: families.map((f) => [
          html`<a href="${familyHref(f.id)}">${v.familyLabel(f.id)}</a>`,
          f.providedBy ? issuersOf(f) : '–',
          f.requestedBy ? askersOf(f) : '–',
        ]),
      },
    )}
    <div class="grid-2">
      <section class="card">
        <h2>${L('Requested, but no registered issuer', 'Angefragt, aber kein registrierter Aussteller')}</h2>
        <p class="sub">${L(
          'Credentials relying parties ask for that no party in this register declares to issue. Their issuers may be registered elsewhere, for example PID providers.',
          'Nachweise, die angefragt werden, die aber kein Beteiligter in diesem Register auszustellen angibt. Ihre Aussteller können anderswo registriert sein, etwa PID-Anbieter.',
        )}</p>
        ${demandOnly.length
          ? html`<ul>${demandOnly.map((f) => html`<li><a href="${familyHref(f.id)}">${v.familyLabel(f.id)}</a>: ${fmt(f.requestedBy)} ${L('parties', 'Beteiligte')}</li>`)}</ul>`
          : html`<p class="empty">${L('None', 'Keine')}</p>`}
      </section>
      <section class="card">
        <h2>${L('Issued, but nobody asks for it', 'Ausgestellt, aber von niemandem angefragt')}</h2>
        <p class="sub">${L(
          'Credentials a registered party issues that no intended use in this register requests.',
          'Nachweise, die ein registrierter Beteiligter ausstellt, die aber keine beabsichtigte Verwendung in diesem Register anfragt.',
        )}</p>
        ${supplyOnly.length
          ? html`<ul>${supplyOnly.map(
              (f) => html`<li><a href="${familyHref(f.id)}">${v.familyLabel(f.id)}</a>: ${L('issued by', 'ausgestellt von')} ${issuersOf(f)}</li>`,
            )}</ul>`
          : html`<p class="empty">${L('None', 'Keine')}</p>`}
      </section>
    </div>
    <div class="grid-2">
      ${figure(
        L('Parties per data protection authority', 'Beteiligte je Datenschutzaufsicht'),
        L(
          'The supervisory authority each party names; in Germany mostly the authority of its federal state',
          'Die Aufsichtsbehörde, die jeder Beteiligte nennt; in Deutschland meist die seines Bundeslands',
        ),
        hbar(authorities.map(({ name, parties }) => ({ label: name ?? none, value: parties, href: name ? route('search', { authority: name }) : undefined }))),
        { head: [L('Authority', 'Behörde'), L('Parties', 'Beteiligte')], rows: authorities.map(({ name, parties }) => [name ?? none, parties]) },
      )}
      <section class="card">
        <h2>${L('Roles by sector', 'Rollen nach Sektor')}</h2>
        ${dataTable({
          head: [L('Role', 'Rolle'), L('Public sector', 'Öffentliche Stellen'), L('Private', 'Privat'), L('Total', 'Gesamt')],
          rows: roles.map((r) => [html`<a href="${route('search', { role: r.role })}">${roleLabel(r.role)}</a>`, r.public, r.private, r.public + r.private]),
        })}
        <h3>${L('Entitlement and declaration differ', 'Berechtigung und Angabe weichen ab')}</h3>
        <p>${LH(
          html`<strong>${plural(mismatched, 'party is', 'parties are')}</strong> entitled to issue attestations but declare none, or the other way round. Not wrong in itself: an entitlement can be meant for later. The <a href="${route('quality')}">data quality page</a> names them.`,
          html`<strong>${plural(mismatched, 'Beteiligter ist', 'Beteiligte sind')}</strong> zur Ausstellung berechtigt, ohne einen Nachweis anzugeben, oder umgekehrt. Nicht an sich falsch: Eine Berechtigung kann für später gedacht sein. Die Seite <a href="${route('quality')}">Datenqualität</a> nennt sie.`,
        )}</p>
      </section>
    </div>
    <section class="card">
      <h2>${L('Certificates', 'Zertifikate')}</h2>
      ${statTiles([
        ...certificates.kinds.map(certTile),
        {
          label: L('Revoked without a stated reason', 'Ohne genannten Grund widerrufen'),
          value: unspecified,
          note: L(`of ${plural(revoked, 'revocation', 'revocations')} (${pct(unspecified / Math.max(1, revoked))})`, `von ${plural(revoked, 'Widerruf', 'Widerrufen')} (${pct(unspecified / Math.max(1, revoked))})`),
        },
      ])}
      <h3>${L('When the valid certificates expire', 'Wann die gültigen Zertifikate ablaufen')}</h3>
      <p class="sub">${L(
        `Valid certificates by month of expiry. The first runs out on ${date(firstExpiry)}.`,
        `Gültige Zertifikate nach Ablaufmonat. Das erste läuft am ${date(firstExpiry)} ab.`,
      )}</p>
      ${columns(expiry, { height: 180 })}
      <h3>${L('Revocation reasons', 'Widerrufsgründe')}</h3>
      <p class="sub">${L('As stated in the register, both kinds of certificate', 'Wie im Register angegeben, beide Zertifikatsarten')}</p>
      <div class="narrow-chart">${hbar(reasons.map((r) => ({ label: r.reason, value: r.certificates })))}</div>
      ${expiring.total
        ? html`<h3>${L('Expiring within 90 days', 'Laufen in 90 Tagen ab')}</h3>${dataTable({
            head: [L('Party', 'Beteiligter'), L('Kind', 'Art'), L('Valid until', 'Gültig bis')],
            rows: expiring.items.map((c) => [rpLink(c.party), certKindLabel(c.kind), date(c.validUntil)]),
          })}${expiring.total > expiring.items.length
            ? html`<p class="small muted after-chart">${L(
                `The ${fmt(expiring.items.length)} of ${fmt(expiring.total)} certificates that expire first.`,
                `Die ${fmt(expiring.items.length)} von ${fmt(expiring.total)} Zertifikaten, die zuerst ablaufen.`,
              )}</p>`
            : ''}`
        : ''}
    </section>`;
}

export const ecosystemPage: PageModule<Received<EcosystemStats>> = {
  section: 'ecosystem',
  load: (api) => api.ecosystem(),
  title: () => L('Ecosystem', 'Ökosystem'),
  render: (v, { data }) => page(v, data),
};

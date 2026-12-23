import { type Analytics, rolesOf } from '../lib/analytics.ts';
import { revokedBy } from '../lib/history.ts';
import { ecosystemGraph } from '../lib/graph.ts';
import { columns, dataTable, figure, hbar, pairedBars, statTiles } from '../ui/charts.ts';
import { type Html, L, LH, date, fmt, html, locale, pct, plural, route } from '../ui/dom.ts';
import { ecosystemChart } from '../ui/graph.ts';
import { certKindLabel, familyHref, pageHeader, roleLabel, rpLink } from '../ui/parts.ts';

const monthLabel = (ym: string, long = false) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(locale(), { month: long ? 'long' : 'short', year: long ? 'numeric' : '2-digit', timeZone: 'UTC' });

/** Every month from `from` to `to`, both as YYYY-MM. */
function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number) as [number, number];
  while (`${y}-${String(m).padStart(2, '0')}` <= to) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    if (++m > 12) (m = 1), y++;
  }
  return out;
}

export function ecosystemPage(a: Analytics): Html {
  const families = a.familiesByDemand();
  const demandOnly = families.filter((f) => f.requestedBy.size > 0 && f.providedBy.size === 0);
  const supplyOnly = families.filter((f) => f.providedBy.size > 0 && f.requestedBy.size === 0);
  const graph = ecosystemGraph(a);
  const partyList = (ids: Iterable<string>) => html`${[...ids].map((id, i) => html`${i ? ', ' : ''}${rpLink(a.rp(id)!)}`)}`;
  const none = L('None given', 'Keine angegeben');

  const authorities = new Map<string, number>();
  for (const rp of a.rps) authorities.set(rp.authority?.name ?? '', (authorities.get(rp.authority?.name ?? '') ?? 0) + 1);
  const authorityRows = [...authorities.entries()].sort((x, y) => y[1] - x[1]);

  const roleKeys = ['verifier', 'both', 'issuer', 'none'] as const;
  const roleRows = roleKeys.map((r) => ({
    r,
    pub: a.rps.filter((rp) => rp.isPublic && rolesOf(rp) === r).length,
    priv: a.rps.filter((rp) => !rp.isPublic && rolesOf(rp) === r).length,
  }));
  const mismatched = a.rps.filter((rp) => rp.entitlements.some((e) => /EAA_Provider|PID_Provider/.test(e)) !== rp.roles.issuer).length;

  const certs = a.rps.flatMap((rp) => rp.certificates.map((c) => ({ rp, c })));
  const valid = certs.filter(({ c }) => c.status === 'valid');
  const revoked = certs.filter(({ c }) => revokedBy(c, a.register.syncedAt));
  const soon = new Date(new Date(a.register.syncedAt).getTime() + 90 * 864e5).toISOString();
  const expiring = valid.filter(({ c }) => c.validUntil <= soon).sort((x, y) => x.c.validUntil.localeCompare(y.c.validUntil));
  const reasons = new Map<string, number>();
  for (const { c } of revoked) reasons.set(c.reason ?? '–', (reasons.get(c.reason ?? '–') ?? 0) + 1);
  const unspecified = revoked.filter(({ c }) => !c.reason || c.reason === 'unspecified').length;

  // When the valid certificates run out, month by month.
  const lastExpiry = valid.map(({ c }) => c.validUntil.slice(0, 7)).sort().at(-1);
  const months = lastExpiry ? monthsBetween(a.register.syncedAt.slice(0, 7), lastExpiry) : [];
  const expiry = months.map((ym) => {
    const value = valid.filter(({ c }) => c.validUntil.slice(0, 7) === ym).length;
    return {
      label: monthLabel(ym),
      value,
      tip: L(`${monthLabel(ym, true)}: ${plural(value, 'valid certificate expires', 'valid certificates expire')}`, `${monthLabel(ym, true)}: ${plural(value, 'gültiges Zertifikat läuft ab', 'gültige Zertifikate laufen ab')}`),
    };
  });
  const firstExpiry = valid.map(({ c }) => c.validUntil).sort()[0];

  const certTile = (kind: string) => {
    const list = certs.filter(({ c }) => c.kind === kind);
    const gone = list.filter(({ c }) => revokedBy(c, a.register.syncedAt)).length;
    return {
      label: L(`${certKindLabel(kind)}s, valid`, `${certKindLabel(kind)}e, gültig`),
      value: list.filter(({ c }) => c.status === 'valid').length,
      note: L(
        `${fmt(gone)} of ${fmt(list.length)} issued were revoked (${pct(gone / Math.max(1, list.length))})`,
        `${fmt(gone)} von ${fmt(list.length)} ausgestellten wurden widerrufen (${pct(gone / Math.max(1, list.length))})`,
      ),
    };
  };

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
          label: a.familyLabel(f.family.id),
          href: familyHref(f.family.id),
          a: f.providedBy.size,
          b: f.requestedBy.size,
          hrefA: route('search', { issues: f.family.id }),
          hrefB: route('search', { asks: f.family.id }),
          tipA: L(`${a.familyLabel(f.family.id)}: issued by ${fmt(f.providedBy.size)} parties`, `${a.familyLabel(f.family.id)}: ausgestellt von ${fmt(f.providedBy.size)} Beteiligten`),
          tipB: L(
            `${a.familyLabel(f.family.id)}: asked for by ${fmt(f.requestedBy.size)} parties in ${fmt(f.uses)} intended uses`,
            `${a.familyLabel(f.family.id)}: angefragt von ${fmt(f.requestedBy.size)} Beteiligten in ${fmt(f.uses)} beabsichtigten Verwendungen`,
          ),
          tip: L(
            `${a.familyLabel(f.family.id)}: issued by ${fmt(f.providedBy.size)}, asked for by ${fmt(f.requestedBy.size)} parties in ${fmt(f.uses)} intended uses`,
            `${a.familyLabel(f.family.id)}: ausgestellt von ${fmt(f.providedBy.size)}, angefragt von ${fmt(f.requestedBy.size)} Beteiligten in ${fmt(f.uses)} beabsichtigten Verwendungen`,
          ),
        })),
        { a: L('Issued by', 'Ausgestellt von'), b: L('Asked for by', 'Angefragt von') },
      ),
      {
        head: [L('Credential', 'Nachweis'), L('Issued by', 'Ausgestellt von'), L('Requested by', 'Angefragt von'), L('Intended uses', 'Beabsichtigte Verwendungen')],
        rows: families.map((f) => [html`<a href="${familyHref(f.family.id)}">${a.familyLabel(f.family.id)}</a>`, f.providedBy.size, f.requestedBy.size, f.uses]),
      },
    )}
    ${figure(
      L('Who issues what, and who asks for it', 'Wer was ausstellt und wer es anfragt'),
      L(
        'Each line connects a party with a credential it declares to issue or to ask for. A party that does both is on both sides. Point at a name to follow its connections.',
        'Jede Linie verbindet einen Beteiligten mit einem Nachweis, den er auszustellen oder anzufragen angibt. Wer beides tut, steht auf beiden Seiten. Zeigen Sie auf einen Namen, um seinen Verbindungen zu folgen.',
      ),
      html`${ecosystemChart(a, graph)}${graph.unlinked.length
        ? html`<p class="small muted after-chart">${plural(graph.unlinked.length, L('party names', 'Beteiligter nennt'), L('parties name', 'Beteiligte nennen'))} ${L('no credential and', 'keinen Nachweis und')} ${graph.unlinked.length === 1 ? L('is', 'fehlt') : L('are', 'fehlen')} ${L('not shown', 'hier')}: ${partyList(graph.unlinked)}</p>`
        : ''}`,
      {
        head: [L('Credential', 'Nachweis'), L('Issued by', 'Ausgestellt von'), L('Requested by', 'Angefragt von')],
        rows: families.map((f) => [
          html`<a href="${familyHref(f.family.id)}">${a.familyLabel(f.family.id)}</a>`,
          f.providedBy.size ? partyList(f.providedBy) : '–',
          f.requestedBy.size ? partyList(f.requestedBy) : '–',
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
          ? html`<ul>${demandOnly.map((f) => html`<li><a href="${familyHref(f.family.id)}">${a.familyLabel(f.family.id)}</a>: ${fmt(f.requestedBy.size)} ${L('parties', 'Beteiligte')}</li>`)}</ul>`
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
              (f) => html`<li><a href="${familyHref(f.family.id)}">${a.familyLabel(f.family.id)}</a>: ${L('issued by', 'ausgestellt von')} ${partyList(f.providedBy)}</li>`,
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
        hbar(authorityRows.map(([name, n]) => ({ label: name || none, value: n, href: name ? route('search', { authority: name }) : undefined }))),
        { head: [L('Authority', 'Behörde'), L('Parties', 'Beteiligte')], rows: authorityRows.map(([n, v]) => [n || none, v]) },
      )}
      <section class="card">
        <h2>${L('Roles by sector', 'Rollen nach Sektor')}</h2>
        ${dataTable({
          head: [L('Role', 'Rolle'), L('Public sector', 'Öffentliche Stellen'), L('Private', 'Privat'), L('Total', 'Gesamt')],
          rows: roleRows.map(({ r, pub, priv }) => [html`<a href="${route('search', { role: r })}">${roleLabel(r)}</a>`, pub, priv, pub + priv]),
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
        certTile('registration_certificate'),
        certTile('access_certificate'),
        {
          label: L('Revoked without a stated reason', 'Ohne genannten Grund widerrufen'),
          value: unspecified,
          note: L(`of ${plural(revoked.length, 'revocation', 'revocations')} (${pct(unspecified / Math.max(1, revoked.length))})`, `von ${plural(revoked.length, 'Widerruf', 'Widerrufen')} (${pct(unspecified / Math.max(1, revoked.length))})`),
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
      <div class="narrow-chart">${hbar([...reasons.entries()].sort((x, y) => y[1] - x[1]).map(([r, n]) => ({ label: r, value: n })))}</div>
      ${expiring.length
        ? html`<h3>${L('Expiring within 90 days', 'Laufen in 90 Tagen ab')}</h3>${dataTable({
            head: [L('Party', 'Beteiligter'), L('Kind', 'Art'), L('Valid until', 'Gültig bis')],
            rows: expiring.map(({ rp, c }) => [rpLink(rp), certKindLabel(c.kind), date(c.validUntil)]),
          })}`
        : ''}
    </section>`;
}

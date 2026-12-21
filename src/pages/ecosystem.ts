import { type Analytics, rolesOf } from '../lib/analytics.ts';
import { dataTable, figure, hbar, statTiles } from '../ui/charts.ts';
import { type Html, L, date, fmt, html, route } from '../ui/dom.ts';
import { certKindLabel, familyHref, pageHeader, roleLabel, rpLink } from '../ui/parts.ts';

export function ecosystemPage(a: Analytics): Html {
  const families = a.familiesByDemand();
  const demandOnly = families.filter((f) => f.requestedBy.size > 0 && f.providedBy.size === 0);
  const supplyOnly = families.filter((f) => f.providedBy.size > 0 && f.requestedBy.size === 0);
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

  const entitlementRows = a.rps
    .filter((rp) => rp.entitlements.some((e) => /EAA_Provider|PID_Provider/.test(e)) !== rp.roles.issuer)
    .map((rp) => [rpLink(rp), rp.entitlements.join(', ') || '–', rp.provides.length]);

  const certs = a.rps.flatMap((rp) => rp.certificates.map((c) => ({ rp, c })));
  const soon = new Date(new Date(a.register.syncedAt).getTime() + 90 * 864e5).toISOString();
  const expiring = certs.filter(({ c }) => c.status === 'valid' && c.validUntil <= soon).sort((x, y) => x.c.validUntil.localeCompare(y.c.validUntil));
  const reasons = new Map<string, number>();
  for (const { c } of certs) if (c.revokedAt) reasons.set(c.reason ?? '–', (reasons.get(c.reason ?? '–') ?? 0) + 1);

  return html`
    ${pageHeader(
      L('Ecosystem', 'Ökosystem'),
      L(
        'Supply and demand between issuers and relying parties, who supervises whom, and the certificates behind the registrations.',
        'Angebot und Nachfrage zwischen Ausstellern und vertrauenden Beteiligten, wer wen beaufsichtigt und die Zertifikate hinter den Registrierungen.',
      ),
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
              (f) => html`<li><a href="${familyHref(f.family.id)}">${a.familyLabel(f.family.id)}</a>: ${L('issued by', 'ausgestellt von')} ${[...f.providedBy].map((id, i) => html`${i ? ', ' : ''}${rpLink(a.rp(id)!)}`)}</li>`,
            )}</ul>`
          : html`<p class="empty">${L('None', 'Keine')}</p>`}
      </section>
    </div>
    <section class="card">
      <h2>${L('Supply and demand per credential', 'Angebot und Nachfrage je Nachweis')}</h2>
      ${dataTable({
        head: [L('Credential', 'Nachweis'), L('Issued by', 'Ausgestellt von'), L('Requested by', 'Angefragt von'), L('Intended uses', 'Beabsichtigte Verwendungen')],
        rows: families.map((f) => [html`<a href="${familyHref(f.family.id)}">${a.familyLabel(f.family.id)}</a>`, f.providedBy.size, f.requestedBy.size, f.uses]),
      })}
    </section>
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
        <p class="sub">${L(
          'Parties entitled to issue attestations that declare none, or the other way round. Not wrong in itself: an entitlement can be meant for later.',
          'Beteiligte, die zur Ausstellung berechtigt sind, aber keinen Nachweis angeben, oder umgekehrt. Nicht an sich falsch: Eine Berechtigung kann für später gedacht sein.',
        )}</p>
        ${entitlementRows.length
          ? dataTable({ head: [L('Party', 'Beteiligter'), L('Entitlements', 'Berechtigungen'), L('Provided attestations', 'Ausgestellte Nachweise')], rows: entitlementRows })
          : html`<p class="empty">${L('None', 'Keine')}</p>`}
      </section>
    </div>
    <section class="card">
      <h2>${L('Certificates', 'Zertifikate')}</h2>
      ${statTiles(
        ['registration_certificate', 'access_certificate'].map((k) => {
          const list = certs.filter(({ c }) => c.kind === k);
          const valid = list.filter(({ c }) => c.status === 'valid').length;
          const revoked = list.filter(({ c }) => c.revokedAt).length;
          return {
            label: certKindLabel(k),
            value: valid,
            note: L(`valid, ${fmt(revoked)} revoked`, `gültig, ${fmt(revoked)} widerrufen`),
          };
        }),
      )}
      <div class="grid-2">
        <div>
          <h3>${L('Revocation reasons', 'Widerrufsgründe')}</h3>
          ${hbar([...reasons.entries()].sort((x, y) => y[1] - x[1]).map(([r, n]) => ({ label: r, value: n })))}
        </div>
        <div>
          <h3>${L('Valid certificates expiring within 90 days', 'Gültige Zertifikate, die in 90 Tagen ablaufen')}</h3>
          ${expiring.length
            ? dataTable({
                head: [L('Party', 'Beteiligter'), L('Kind', 'Art'), L('Valid until', 'Gültig bis')],
                rows: expiring.map(({ rp, c }) => [rpLink(rp), certKindLabel(c.kind), date(c.validUntil)]),
              })
            : html`<p class="empty">${L(`None before ${date(soon)}.`, `Keine vor dem ${date(soon)}.`)}</p>`}
        </div>
      </div>
    </section>`;
}

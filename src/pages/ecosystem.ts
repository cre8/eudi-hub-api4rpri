import { type Analytics, ROLE_LABELS, rolesOf } from '../lib/analytics.ts';
import { dataTable, figure, hbar, statTiles } from '../ui/charts.ts';
import { type Html, date, fmt, html, route } from '../ui/dom.ts';
import { familyHref, pageHeader, rpLink } from '../ui/parts.ts';

export function ecosystemPage(a: Analytics): Html {
  const families = a.familiesByDemand();
  const demandOnly = families.filter((f) => f.requestedBy.size > 0 && f.providedBy.size === 0);
  const supplyOnly = families.filter((f) => f.providedBy.size > 0 && f.requestedBy.size === 0);

  const authorities = new Map<string, number>();
  for (const rp of a.rps) authorities.set(rp.authority?.name ?? 'None given', (authorities.get(rp.authority?.name ?? 'None given') ?? 0) + 1);
  const authorityRows = [...authorities.entries()].sort((x, y) => y[1] - x[1]);

  const roleKeys = ['verifier', 'both', 'issuer', 'none'] as const;
  const roleRows = roleKeys.map((r) => ({
    r,
    pub: a.rps.filter((rp) => rp.isPublic && rolesOf(rp) === r).length,
    priv: a.rps.filter((rp) => !rp.isPublic && rolesOf(rp) === r).length,
  }));

  const entitlementRows = a.rps
    .filter((rp) => {
      const entitled = rp.entitlements.some((e) => /EAA_Provider|PID_Provider/.test(e));
      return entitled !== rp.roles.issuer;
    })
    .map((rp) => [rpLink(rp), rp.entitlements.join(', ') || '–', rp.provides.length]);

  const certs = a.rps.flatMap((rp) => rp.certificates.map((c) => ({ rp, c })));
  const now = a.register.syncedAt;
  const soon = new Date(new Date(now).getTime() + 90 * 864e5).toISOString();
  const expiring = certs.filter(({ c }) => c.status === 'valid' && c.validUntil <= soon).sort((x, y) => x.c.validUntil.localeCompare(y.c.validUntil));
  const reasons = new Map<string, number>();
  for (const { c } of certs) if (c.revokedAt) reasons.set(c.reason ?? 'none given', (reasons.get(c.reason ?? 'none given') ?? 0) + 1);
  const kinds = ['registration_certificate', 'access_certificate'];

  return html`
    ${pageHeader('Ecosystem', 'Supply and demand between issuers and relying parties, who supervises whom, and the certificates behind the registrations.')}
    <div class="grid-2">
      <section class="card">
        <h2>Requested, but no registered issuer</h2>
        <p class="sub">Credentials relying parties ask for that no party in this register declares to issue. Their issuers may be registered elsewhere, for example PID providers.</p>
        ${demandOnly.length ? html`<ul>${demandOnly.map((f) => html`<li><a href="${familyHref(f.family.id)}">${f.family.label}</a>: ${fmt(f.requestedBy.size)} parties</li>`)}</ul>` : html`<p class="empty">None</p>`}
      </section>
      <section class="card">
        <h2>Issued, but nobody asks for it</h2>
        <p class="sub">Credentials a registered party issues that no intended use in this register requests.</p>
        ${supplyOnly.length ? html`<ul>${supplyOnly.map((f) => html`<li><a href="${familyHref(f.family.id)}">${f.family.label}</a>: issued by ${[...f.providedBy].map((id, i) => html`${i ? ', ' : ''}${rpLink(a.rp(id)!)}`)}</li>`)}</ul>` : html`<p class="empty">None</p>`}
      </section>
    </div>
    <section class="card">
      <h2>Supply and demand per credential</h2>
      ${dataTable({
        head: ['Credential', 'Issued by', 'Requested by', 'Intended uses'],
        rows: families.map((f) => [html`<a href="${familyHref(f.family.id)}">${f.family.label}</a>`, f.providedBy.size, f.requestedBy.size, f.uses]),
      })}
    </section>
    <div class="grid-2">
      ${figure(
        'Parties per data protection authority',
        'The supervisory authority each party names; in Germany mostly the authority of its federal state',
        hbar(authorityRows.map(([name, n]) => ({ label: name, value: n, href: route('search', { authority: name === 'None given' ? undefined : name }) }))),
        { head: ['Authority', 'Parties'], rows: authorityRows.map(([n, v]) => [n, v]) },
      )}
      <section class="card">
        <h2>Roles by sector</h2>
        ${dataTable({
          head: ['Role', 'Public sector', 'Private', 'Total'],
          rows: roleRows.map(({ r, pub, priv }) => [html`<a href="${route('search', { role: r })}">${ROLE_LABELS[r]}</a>`, pub, priv, pub + priv]),
        })}
        <h3>Entitlement and declaration differ</h3>
        <p class="sub">Parties entitled to issue attestations that declare none, or the other way round. Not wrong in itself: an entitlement can be meant for later.</p>
        ${entitlementRows.length ? dataTable({ head: ['Party', 'Entitlements', 'Provided attestations'], rows: entitlementRows }) : html`<p class="empty">None</p>`}
      </section>
    </div>
    <section class="card">
      <h2>Certificates</h2>
      ${statTiles(
        kinds.flatMap((k) => {
          const list = certs.filter(({ c }) => c.kind === k);
          const label = k === 'registration_certificate' ? 'Registration certificates' : 'Access certificates';
          return [{ label, value: list.filter(({ c }) => c.status === 'valid').length, note: `valid, ${fmt(list.filter(({ c }) => c.revokedAt).length)} revoked` }];
        }),
      )}
      <div class="grid-2">
        <div>
          <h3>Revocation reasons</h3>
          ${hbar([...reasons.entries()].sort((x, y) => y[1] - x[1]).map(([r, n]) => ({ label: r, value: n })))}
        </div>
        <div>
          <h3>Valid certificates expiring within 90 days</h3>
          ${expiring.length
            ? dataTable({ head: ['Party', 'Kind', 'Valid until'], rows: expiring.map(({ rp, c }) => [rpLink(rp), c.kind.replace(/_/g, ' '), date(c.validUntil)]) })
            : html`<p class="empty">None before ${date(soon)}.</p>`}
        </div>
      </div>
    </section>`;
}

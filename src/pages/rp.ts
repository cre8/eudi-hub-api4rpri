import { type Analytics, ROLE_LABELS, rolesOf } from '../lib/analytics.ts';
import { dataTable } from '../ui/charts.ts';
import { type Html, date, extLink, html, pick, plural, route } from '../ui/dom.ts';
import { familyHref, formatLabel, notFound, pageHeader, useCard } from '../ui/parts.ts';

export function rpPage(a: Analytics, id: string): Html {
  const rp = a.rp(id);
  if (!rp) return notFound('This relying party');
  const otherLang = pick(rp.description) === rp.description.en ? rp.description.de : rp.description.en;
  const certs = [...rp.certificates].sort((x, y) => y.validFrom.localeCompare(x.validFrom));
  const certForUse = new Map(rp.certificates.filter((c) => c.intendedUseId).map((c) => [c.intendedUseId!, c]));

  return html`
    ${pageHeader(rp.name, pick(rp.description) || undefined)}
    <p class="badges">
      <span class="badge">${ROLE_LABELS[rolesOf(rp)]}</span>
      <span class="badge">${rp.isPublic ? 'Public sector' : 'Private'}</span>
      <span class="badge">${rp.country}</span>
      <span class="badge">Status: ${rp.status}</span>
      ${rp.entitlements.map((e) => html`<span class="badge" title="ETSI TS 119 475 entitlement">${e.replace(/_/g, ' ')}</span>`)}
    </p>
    ${otherLang ? html`<details><summary>Description in the other language</summary><p>${otherLang}</p></details>` : ''}
    <div class="grid-2">
      <section class="card">
        <h2>Contact</h2>
        <dl class="facts">
          ${rp.legalNames.length ? html`<dt>Legal name</dt><dd>${rp.legalNames.join('; ')}</dd>` : ''}
          ${rp.infoUris.length ? html`<dt>Website</dt><dd>${rp.infoUris.map((u) => extLink(u))}</dd>` : ''}
          ${rp.supportUris.length ? html`<dt>Support</dt><dd>${rp.supportUris.map((u) => extLink(u))}</dd>` : ''}
          ${rp.emails.length ? html`<dt>Email</dt><dd>${rp.emails.join(', ')}</dd>` : ''}
          ${rp.phones.length ? html`<dt>Phone</dt><dd>${rp.phones.join(', ')}</dd>` : ''}
          <dt>Register ID</dt><dd><code>${rp.id}</code></dd>
        </dl>
      </section>
      <section class="card">
        <h2>Data protection authority</h2>
        ${rp.authority
          ? html`<dl class="facts">
              <dt>Name</dt><dd><a href="${route('search', { authority: rp.authority.name })}">${rp.authority.name}</a></dd>
              ${rp.authority.uri ? html`<dt>Complaints</dt><dd>${extLink(rp.authority.uri)}</dd>` : ''}
              ${rp.authority.email ? html`<dt>Email</dt><dd>${rp.authority.email}</dd>` : ''}
              ${rp.authority.phone ? html`<dt>Phone</dt><dd>${rp.authority.phone}</dd>` : ''}
            </dl>`
          : html`<p class="muted">None given</p>`}
      </section>
    </div>
    <section>
      <h2>Intended uses <span class="count">${rp.uses.length}</span></h2>
      ${rp.uses.length === 0
        ? html`<p class="muted">This party has not registered any intended use, so it cannot request credentials from a wallet yet.</p>`
        : html`<div class="uses">${[...rp.uses]
            .sort((x, y) => y.createdAt.localeCompare(x.createdAt))
            .map((u) => {
              const cert = certForUse.get(u.id);
              return html`<div>${useCard(a, rp, u)}${cert ? html`<p class="muted small">Registration certificate ${cert.status}${cert.revokedAt ? ` on ${date(cert.revokedAt)}` : `, valid until ${date(cert.validUntil)}`}</p>` : ''}</div>`;
            })}</div>`}
    </section>
    <section>
      <h2>Provided attestations <span class="count">${rp.provides.length}</span></h2>
      ${rp.provides.length === 0
        ? html`<p class="muted">Declares no attestation it issues.</p>`
        : dataTable({
            head: ['Credential', 'Format', 'Type', 'Registered'],
            rows: rp.provides.map((p) => [
              html`<a href="${familyHref(p.family)}">${a.familyLabel(p.family)}</a>`,
              formatLabel(p.format),
              html`<code>${p.type}</code>`,
              date(p.createdAt),
            ]),
          })}
    </section>
    <section>
      <h2>Certificates <span class="count">${certs.length}</span></h2>
      <p class="muted">${plural(certs.filter((c) => c.status === 'valid').length, 'valid certificate')}, ${plural(certs.filter((c) => c.revokedAt).length, 'revoked')}.</p>
      ${certs.length
        ? dataTable({
            head: ['Kind', 'Status', 'Valid from', 'Valid until', 'Revoked', 'Reason'],
            rows: certs.map((c) => [
              c.kind.replace(/_/g, ' '),
              c.status,
              date(c.validFrom),
              date(c.validUntil),
              c.revokedAt ? date(c.revokedAt) : '–',
              c.reason ?? '–',
            ]),
          })
        : ''}
    </section>`;
}

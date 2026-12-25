import { orNull } from '../lib/api.ts';
import type { Answer, Changes, Party } from '../lib/contract.ts';
import type { Vocabulary } from '../lib/vocabulary.ts';
import { dataTable } from '../ui/charts.ts';
import { type Html, L, date, extLink, fmt, html, pick, plural, preferredLang, route } from '../ui/dom.ts';
import { moreButton } from '../ui/more.ts';
import { certKindLabel, familyHref, formatLabel, notFound, notifyLinks, pageHeader, roleLabel, statusLabel, useCard } from '../ui/parts.ts';
import { eventList, moreHistory } from './changes.ts';
import type { PageModule } from './page.ts';

/** Entries of the history that come with the page. */
const HISTORY = 20;

/** What the register and the mirror's comparisons say about the party over time. */
function history(v: Vocabulary, { data: { events }, meta }: Answer<Changes>): Html {
  return html`<section class="card">
      <h2>${L('History', 'Verlauf')} <span class="count">${events.total}</span></h2>
      <p class="muted">${L(
        `Dates the register gives, and changes seen since ${date(meta.historySince)}.`,
        `Daten, die das Register nennt, und Änderungen seit dem ${date(meta.historySince)}.`,
      )}</p>
      ${eventList(v, events.items, true)}${moreButton('history', events, meta.state)}
    </section>`;
}

/** The party has left the register: what is known of it is its history. */
function goneParty(v: Vocabulary, answer: Answer<Changes>): Html {
  return html`
    ${pageHeader(
      answer.data.events.items[0]!.party.name,
      L('This party is not in the current register. Its history stays.', 'Dieser Beteiligte ist nicht im aktuellen Register. Sein Verlauf bleibt erhalten.'),
    )}
    ${history(v, answer)}`;
}

/** With a field, the page marks it in the intended uses that ask for it. */
function partyPage(v: Vocabulary, { data: rp, meta }: Answer<Party>, changes: Answer<Changes>, field?: string): Html {
  const other = preferredLang() === 'de' ? rp.description.en : rp.description.de;
  const otherLang = other && other !== pick(rp.description) ? other : undefined;
  const certs = [...rp.certificates].sort((x, y) => y.validFrom.localeCompare(x.validFrom));
  const certForUse = new Map(rp.certificates.filter((c) => c.intendedUseId).map((c) => [c.intendedUseId!, c]));
  const valid = certs.filter((c) => c.status === 'valid').length;
  // The register also gives revocation dates that lie ahead of its state, for certificates it still lists as valid.
  const isRevoked = (c: { revokedAt: string | null }) => !!c.revokedAt && c.revokedAt <= meta.hubSyncedAt;
  const revoked = certs.filter(isRevoked).length;
  const scheduled = certs.filter((c) => c.revokedAt && !isRevoked(c)).length;
  // The role and sector badges open the parties that share them; the search's role filter has a value for each exact role.
  const roleParam = { verifier: 'verifier-only', issuer: 'issuer-only', both: 'both', none: 'none' }[rp.role];
  const badgeLink = (label: string, href: string, n: number) => {
    const tip = L(`${plural(n, 'organisation', 'organisations')} in the register`, `${plural(n, 'Organisation', 'Organisationen')} im Register`);
    return html`<a class="badge" href="${href}" data-tip="${tip}" aria-label="${label}: ${tip}">${label}</a>`;
  };

  return html`
    ${pageHeader(
      rp.name,
      pick(rp.description) || undefined,
      html`<p class="badges">
      ${badgeLink(roleLabel(rp.role), route('search', { role: roleParam }), rp.sameRole)}
      ${badgeLink(rp.isPublic ? L('Public sector', 'Öffentliche Stelle') : L('Private', 'Privat'), route('search', { sector: rp.isPublic ? 'public' : 'private' }), rp.sameSector)}
      <span class="badge">${rp.country}</span>
      <span class="badge">${L('Status', 'Status')}: ${statusLabel(rp.status)}</span>
      ${rp.entitlements.map((e) => html`<span class="badge" title="${L('ETSI TS 119 475 entitlement', 'Berechtigung nach ETSI TS 119 475')}">${e.replace(/_/g, ' ')}</span>`)}
    </p>${notifyLinks(v, L('Notify me when it asks for a new credential', 'Benachrichtigen, wenn ein neuer Nachweis angefragt wird'), { party: rp })}`,
    )}
    ${otherLang ? html`<details><summary>${L('Description in German', 'Beschreibung auf Englisch')}</summary><p>${otherLang}</p></details>` : ''}
    <div class="grid-2">
      <section class="card">
        <h2>${L('Contact', 'Kontakt')}</h2>
        <dl class="facts">
          ${rp.legalNames.length ? html`<dt>${L('Legal name', 'Rechtlicher Name')}</dt><dd>${rp.legalNames.join('; ')}</dd>` : ''}
          ${rp.infoUris.length ? html`<dt>${L('Website', 'Website')}</dt><dd>${rp.infoUris.map((u) => extLink(u))}</dd>` : ''}
          ${rp.supportUris.length ? html`<dt>${L('Support', 'Support')}</dt><dd>${rp.supportUris.map((u) => extLink(u))}</dd>` : ''}
          ${rp.emails.length ? html`<dt>${L('Email', 'E-Mail')}</dt><dd>${rp.emails.join(', ')}</dd>` : ''}
          ${rp.phones.length ? html`<dt>${L('Phone', 'Telefon')}</dt><dd>${rp.phones.join(', ')}</dd>` : ''}
          <dt>${L('Identifier', 'Kennung')}</dt><dd><code>${rp.wrpId}</code></dd>
          <dt>${L('Register ID', 'Register-ID')}</dt><dd><code>${rp.id}</code></dd>
        </dl>
      </section>
      <section class="card">
        <h2>${L('Data protection authority', 'Datenschutzaufsicht')}</h2>
        ${rp.authority
          ? html`<dl class="facts">
              <dt>${L('Name', 'Name')}</dt><dd><a href="${route('search', { authority: rp.authority.name })}">${rp.authority.name}</a></dd>
              ${rp.authority.uri ? html`<dt>${L('Complaints', 'Beschwerden')}</dt><dd>${extLink(rp.authority.uri)}</dd>` : ''}
              ${rp.authority.email ? html`<dt>${L('Email', 'E-Mail')}</dt><dd>${rp.authority.email}</dd>` : ''}
              ${rp.authority.phone ? html`<dt>${L('Phone', 'Telefon')}</dt><dd>${rp.authority.phone}</dd>` : ''}
            </dl>`
          : html`<p class="muted">${L('None given', 'Keine angegeben')}</p>`}
      </section>
    </div>
    <section class="card">
      <h2>${L('Intended uses', 'Beabsichtigte Verwendungen')} <span class="count">${rp.uses.length}</span></h2>
      ${rp.uses.length === 0
        ? html`<p class="muted">${L(
            'This party has not registered any intended use, so it cannot request credentials from a wallet yet.',
            'Dieser Beteiligte hat keine beabsichtigte Verwendung registriert und kann daher noch keine Nachweise aus einer Wallet anfragen.',
          )}</p>`
        : html`<div class="uses">${[...rp.uses]
            .sort((x, y) => y.createdAt.localeCompare(x.createdAt))
            .map((u) => {
              const cert = certForUse.get(u.id);
              const note = !cert
                ? ''
                : cert.revokedAt && !isRevoked(cert)
                  ? L(`Registration certificate ${statusLabel(cert.status)}, revocation scheduled for ${date(cert.revokedAt)}`, `Registrierungszertifikat ${statusLabel(cert.status)}, Widerruf für den ${date(cert.revokedAt)} angekündigt`)
                : cert.revokedAt
                  ? L(`Registration certificate revoked on ${date(cert.revokedAt)}`, `Registrierungszertifikat am ${date(cert.revokedAt)} widerrufen`)
                  : L(`Registration certificate ${statusLabel(cert.status)}, valid until ${date(cert.validUntil)}`, `Registrierungszertifikat ${statusLabel(cert.status)}, gültig bis ${date(cert.validUntil)}`);
              return html`<div>${useCard(v, u, { highlight: field })}${note ? html`<p class="muted small">${note}</p>` : ''}</div>`;
            })}</div>`}
    </section>
    <section class="card">
      <h2>${L('Provided attestations', 'Ausgestellte Nachweise')} <span class="count">${rp.provides.length}</span></h2>
      ${rp.provides.length === 0
        ? html`<p class="muted">${L('Declares no attestation it issues.', 'Gibt keinen Nachweis an, den er ausstellt.')}</p>`
        : dataTable({
            head: [L('Credential', 'Nachweis'), L('Format', 'Format'), L('Type', 'Typ'), L('Registered', 'Registriert')],
            rows: rp.provides.map((p) => [
              html`<a href="${familyHref(p.family)}">${v.familyLabel(p.family)}</a>`,
              formatLabel(p.format),
              html`<code>${p.type}</code>`,
              date(p.createdAt),
            ]),
          })}
    </section>
    <section class="card">
      <h2>${L('Certificates', 'Zertifikate')} <span class="count">${certs.length}</span></h2>
      <p class="muted">${L(`${fmt(valid)} valid, ${fmt(revoked)} revoked${scheduled ? `, ${fmt(scheduled)} with a revocation scheduled` : ''}.`, `${fmt(valid)} gültig, ${fmt(revoked)} widerrufen${scheduled ? `, ${fmt(scheduled)} mit angekündigtem Widerruf` : ''}.`)}</p>
      ${certs.length
        ? dataTable({
            head: [L('Kind', 'Art'), L('Status', 'Status'), L('Valid from', 'Gültig ab'), L('Valid until', 'Gültig bis'), L('Revoked', 'Widerrufen'), L('Reason', 'Grund')],
            rows: certs.map((c) => [
              certKindLabel(c.kind),
              statusLabel(c.status),
              date(c.validFrom),
              date(c.validUntil),
              !c.revokedAt ? '–' : isRevoked(c) ? date(c.revokedAt) : L(`${date(c.revokedAt)} (scheduled)`, `${date(c.revokedAt)} (angekündigt)`),
              c.reason ?? '–',
            ]),
          })
        : ''}
    </section>
    ${history(v, changes)}`;
}

export const rpPage: PageModule<[Answer<Party> | null, Answer<Changes> | null]> = {
  section: 'search',
  // Without an id the changes would be those of everybody.
  load: (api, { id }) => Promise.all([orNull(api.party(id)), id ? api.changes({ party: id }, { limit: HISTORY }) : null]),
  title: (_v, [party, changes]) => party?.data.name ?? changes?.data.events.items[0]?.party.name ?? L('Not found', 'Nicht gefunden'),
  render: (v, [party, changes], { params }) =>
    party && changes ? partyPage(v, party, changes, params.field)
    : changes?.data.events.items.length ? goneParty(v, changes)
    : notFound(L('This relying party', 'Dieser vertrauende Beteiligte')),
  lists: { history: moreHistory },
};

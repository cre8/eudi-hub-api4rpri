import type { RegistrationRecordPayload, SourceInfo, WalletRelyingParty } from '../common/types';
import { FAMILIES, shortType } from './aliases';
import { normalizeCertificate, normalizeRelyingParty } from './normalize';
import type { Certificate, Family, RawCertificate, RawCredentialMeta, RawRelyingParty, RawRequestedCredential, RelyingParty } from './types';

/** What a WRP of the register state and a registration record have in common. */
type Registered = Pick<
  RegistrationRecordPayload,
  'tradeName' | 'legalPerson' | 'naturalPerson' | 'infoURI' | 'supportURI' | 'email' | 'phone' | 'services' | 'entitlements' | 'isPSB' | 'supervisoryAuthority'
> & { country?: string; x_source?: Pick<SourceInfo, 'id' | 'intendedUses' | 'providedAttestations' | 'supervisoryAuthority'> };

interface Extra {
  wrpId: string;
  status: string;
  /** Stands in for a creation date the hub does not give: when this service first saw the party. */
  firstSeen: string;
}

/**
 * The registration in the shape the hub's transparency API has, so that the normaliser
 * reads hub data and register state alike. The hub's ids and dates are in x_source.
 */
function rawParty(r: Registered, x: Extra): RawRelyingParty {
  const sa = r.supervisoryAuthority ?? r.x_source?.supervisoryAuthority;
  const contact = r.supervisoryAuthority;
  return {
    id: r.x_source?.id ?? x.wrpId,
    displayName: r.tradeName ?? r.legalPerson?.legalName[0] ?? (`${r.naturalPerson?.givenName ?? ''} ${r.naturalPerson?.familyName ?? ''}`.trim() || x.wrpId),
    legalNames: r.legalPerson?.legalName,
    country: r.country,
    infoUris: r.infoURI,
    contact: { supportUris: r.supportURI, emails: r.email, phones: r.phone },
    serviceDescriptions: (r.services ?? []).flatMap((s) => s.srvDescription.map((d) => ({ lang: d.lang, value: d.content }))),
    entitlements: r.entitlements,
    isPublicSectorBody: r.isPSB,
    supervisoryAuthority: sa?.name ? { legalNames: [sa.name], email: contact?.email[0], phone: contact?.phone[0], uri: contact?.formURI[0] } : null,
    status: x.status,
    // The record keeps no id for an attestation; the history gives them ids of its own.
    providedAttestations: (r.x_source?.providedAttestations ?? []).map((p) => ({ id: '', format: p.format, meta: p.meta as RawCredentialMeta, createdAt: p.createdAt ?? x.firstSeen })),
    intendedUses: (r.x_source?.intendedUses ?? []).map((u) => ({
      intendedUseId: u.intendedUseId,
      status: u.status,
      createdAt: u.createdAt ?? x.firstSeen,
      revocationDate: u.revocationDate,
      purpose: u.purpose.map((p) => ({ lang: p.lang, value: p.content })),
      privacyPolicy: u.privacyPolicy,
      requestedCredentials: u.requestedCredentials as RawRequestedCredential[],
    })),
  };
}

/** The hub lists registration certificates before access certificates, each by start of validity. */
const certificateOrder = (c: RawCertificate) => `${c.certificateType === 'registration_certificate' ? 0 : 1}${c.validFrom}`;

/** Every certificate ever issued to the WRP, in the order of the hub. */
export function certificatesOf(w: WalletRelyingParty): Certificate[] {
  return w.certificates
    .map((c): RawCertificate => ({
      certificateType: c.certificateType,
      status: c.status,
      validFrom: c.validFrom,
      validUntil: c.validUntil ?? '',
      // The hub's own date and reason; the date can lie ahead, for an announced revocation.
      revokedAt: c.x_source?.revokedAt ?? c.revokedAt,
      revocationReason: c.x_source ? c.x_source.revocationReason : c.revocationReason,
      intendedUseId: c.intendedUseIdentifier,
    }))
    .sort((a, b) => (certificateOrder(a) < certificateOrder(b) ? -1 : certificateOrder(a) > certificateOrder(b) ? 1 : 0))
    .map(normalizeCertificate);
}

/** A party of the register state, normalised. */
export function partyOfState(w: WalletRelyingParty): RelyingParty {
  return { ...normalizeRelyingParty(rawParty(w, { wrpId: w.wrpId, status: w.status, firstSeen: w.firstRegisteredAt })), certificates: certificatesOf(w) };
}

/** A party as one registration record states it. Records say nothing about certificates. */
export function partyOfRecord(r: RegistrationRecordPayload, recordedAt: string): RelyingParty {
  return normalizeRelyingParty(rawParty(r, { wrpId: r.sub, status: r.registration_status, firstSeen: recordedAt }));
}

export interface Parties {
  /** By name, the order of every list that has no other. */
  rps: RelyingParty[];
  families: Family[];
}

const byName = new Intl.Collator('de').compare;

/** The parties registered now and the credential families in use, both in their fixed order. */
export function registeredParties(wrps: WalletRelyingParty[]): Parties {
  // While a party moves to another wrpId, two registrations can carry the same hub id: the later one counts.
  const byId = new Map<string, { w: WalletRelyingParty; rp: RelyingParty }>();
  for (const w of wrps) {
    if (w.status === 'cancelled') continue;
    const rp = partyOfState(w);
    const other = byId.get(rp.id);
    if (!other || Number(other.w.lastSequenceNumber) < Number(w.lastSequenceNumber)) byId.set(rp.id, { w, rp });
  }
  const rps = [...byId.values()].map((x) => x.rp).sort((a, b) => (a.id < b.id ? -1 : 1));

  // Types without a family become families of their own, so there is one list to read.
  const families: Family[] = FAMILIES.map((f) => ({ ...f }));
  const known = new Set(families.map((f) => f.id));
  for (const rp of rps) {
    for (const c of [...rp.uses.flatMap((u) => u.credentials), ...rp.provides]) {
      if (!known.has(c.family)) {
        known.add(c.family);
        families.push({ id: c.family, label: shortType(c.type), types: [c.type] });
      }
    }
  }
  return { rps: rps.sort((a, b) => byName(a.name, b.name)), families };
}

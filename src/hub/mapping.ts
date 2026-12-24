import { X509Certificate } from 'node:crypto';
import {
  OfficialRecord,
  ProvidedAttestation,
  RegistrationRecordPayload,
  RegistrationStatus,
  RevocationReason,
  SignedArtifact,
  SourceInfo,
  SourceRevocation,
  SupervisoryAuthority,
  WalletRelyingPartyService,
} from '../common/types';
import { asArray, cmpUtf8, decodeJwsPayload, fingerprint, isoDate } from '../common/util';
import { HubCertificate, HubWrp } from './hub.client';

/**
 * Mapping of EUDI Hub Transparency API data to the content of EN 319 486
 * registration records and certificate events.
 */

const PSEUDONYM_TYPE = 'http://data.eudi-hub.de/eudi/id/DatenuebermittlerPseudonymId';
const TRADE_REGISTER_TYPE = 'http://data.eudi-hub.de/eudi/id/Handelsregisternummer';

/** Table A.16: typeCode for an identifier type URI. */
const TYPE_CODES: Record<string, string> = {
  'http://data.europa.eu/eudi/id/EORI-No': 'EORI',
  'http://data.europa.eu/eudi/id/LEI': 'LEI',
  'http://data.europa.eu/eudi/id/EUID': 'EUID',
  'http://data.europa.eu/eudi/id/VATIN': 'VAT',
  'http://data.europa.eu/eudi/id/TIN': 'TIN',
  'http://data.europa.eu/eudi/id/Excise': 'EXCISE',
};

export function typeCodeFor(type: string | undefined): string {
  return (type && TYPE_CODES[type]) || 'OTHER';
}

/**
 * wrpId: the semantic identifier used in the WRP certificates. The hub issues
 * certificates with organizationIdentifier / sub "DP:DE-<pseudonym>", where
 * the pseudonym is the hub identifier of type DatenuebermittlerPseudonymId.
 */
export function wrpIdOf(w: HubWrp): string | undefined {
  const p = w.identifiers.find((i) => i.typeUri === PSEUDONYM_TYPE);
  if (p) return `DP:${w.country}-${p.value}`;
  for (const c of w.certificates) {
    const id = parseHubCertificate(c)?.subjectId;
    if (id) return id;
  }
  return undefined;
}

function mapIdentifier(i: { typeUri: string; value: string }, country: string): RegistrationRecordPayload['identifier'][number] {
  if (i.typeUri === PSEUDONYM_TYPE) {
    return { semanticIdentifier: `DP:${country}-${i.value}`, identifier: i.value, type: i.typeUri, country };
  }
  if (i.typeUri === TRADE_REGISTER_TYPE) {
    // Hub value: "<court>-<register>-<number>", e.g. "Amtsgericht Köln-HRB-98582".
    const m = /^(.*)-(HRA|HRB|GnR|PR|VR|GsR)-(.+)$/.exec(i.value);
    const officialRecord: OfficialRecord = m
      ? { register: 'Handelsregister', authority: m[1], country, reference: `${m[2]} ${m[3]}` }
      : { register: 'Handelsregister', country, reference: i.value };
    // NTR: national trade register (ETSI EN 319 412-1, clause 5.1.4).
    return { semanticIdentifier: `NTR${country}-${i.value}`, identifier: i.value, type: i.typeUri, country, officialRecord };
  }
  return { semanticIdentifier: i.value, identifier: i.value, type: i.typeUri, country };
}

const CANCELLED_STATUSES = new Set(['cancelled', 'canceled', 'revoked', 'withdrawn', 'terminated', 'deregistered']);

/** registration_status for a hub status; undefined for a status this mapping does not know. */
export function mapStatus(s: unknown): RegistrationStatus | undefined {
  const v = typeof s === 'string' ? s.trim().toLowerCase() : '';
  if (v === 'active') return 'active';
  if (v.startsWith('suspend')) return 'suspended';
  if (CANCELLED_STATUSES.has(v)) return 'cancelled';
  return undefined;
}

function serviceStatus(s: RegistrationStatus): WalletRelyingPartyService['status'] {
  return s === 'cancelled' ? 'revoked' : s;
}

export function mapProvidedAttestations(w: HubWrp): ProvidedAttestation[] {
  const out: ProvidedAttestation[] = [];
  for (const pa of [...w.providedAttestations].sort((a, b) => cmpUtf8(String(a.id), String(b.id)))) {
    const m = pa.meta ?? {};
    const types = [
      ...asArray(m.vctValues as string[]),
      ...asArray(m.vct_values as string[]),
      ...asArray(m.vct as string),
      ...asArray(m.doctypeValue as string),
      ...asArray(m.doctype_value as string),
      ...asArray(m.doctype as string),
    ];
    for (const type of types) out.push({ format: pa.format, type });
  }
  return out;
}

const isoOrUndefined = (v: unknown): string | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
};

/** Revocation dates (also future ones) and unmapped reasons of the hub, by certificate. */
function certificateRevocations(w: HubWrp): SourceRevocation[] {
  const out = new Map<string, SourceRevocation>();
  for (const c of w.certificates) {
    const revokedAt = isoOrUndefined(c.revokedAt);
    const fp = revokedAt && parseHubCertificate(c)?.fingerprint;
    if (fp) out.set(fp, { fingerprint: fp, revokedAt, reason: c.revocationReason ?? undefined });
  }
  return [...out.values()].sort((a, b) => cmpUtf8(a.fingerprint, b.fingerprint));
}

/** Clause A.2.8 requires at least one of email, phone and formURI. */
function hasContact(sa: NonNullable<HubWrp['supervisoryAuthority']>): boolean {
  return !!(sa.email || sa.phone || sa.uri);
}

/**
 * Hub data without an element in the WRP data model: the hub's own list of
 * intended uses (also those without a registration certificate), its dates,
 * and what the mapping would lose. Sorted, so that a changed order in the
 * hub is not a change.
 */
export function sourceInfo(w: HubWrp): SourceInfo {
  const revocations = certificateRevocations(w);
  const sa = w.supervisoryAuthority;
  return {
    id: w.id,
    intendedUses: w.intendedUses
      .map((u) => ({
        intendedUseId: u.intendedUseId,
        status: String(u.status),
        createdAt: isoOrUndefined(u.createdAt),
        revocationDate: isoOrUndefined(u.revocationDate),
        purpose: asArray(u.purpose).map((p) => ({ lang: p.lang, content: p.value })),
        privacyPolicy: u.privacyPolicy ?? undefined,
        requestedCredentials: asArray(u.requestedCredentials),
      }))
      .sort((a, b) => cmpUtf8(a.intendedUseId, b.intendedUseId)),
    providedAttestations: [...w.providedAttestations]
      .sort((a, b) => cmpUtf8(String(a.id), String(b.id)))
      .map((p) => ({ id: p.id, format: p.format, meta: p.meta ?? {}, createdAt: isoOrUndefined(p.createdAt) })),
    certificateRevocations: revocations.length ? revocations : undefined,
    supervisoryAuthority: sa?.legalNames[0] && !hasContact(sa) ? { name: sa.legalNames[0], country: sa.country } : undefined,
  };
}

/**
 * Content of the registration record of a hub WRP: everything except iss,
 * iat and jti. `previous` is the content of the WRP's current record, used to
 * keep the dates of status changes stable.
 */
export function recordContent(
  w: HubWrp,
  wrpId: string,
  registryURI: string,
  serviceIdentifier: string,
  previous: RecordContent | undefined,
  today: string,
  status: RegistrationStatus,
): RecordContent {
  const prevService = previous?.services?.[0];
  const created = [...w.intendedUses.map((u) => u.createdAt), ...w.providedAttestations.map((p) => p.createdAt)].sort()[0];
  const service: WalletRelyingPartyService = {
    serviceIdentifier,
    serviceTradeName: w.displayName,
    srvDescription: w.serviceDescriptions.map((d) => ({ lang: d.lang, content: d.value })),
    // Sorted: the order in which the hub lists them carries no meaning and must not look like a change.
    intendedUseIds: w.intendedUses.map((u) => u.intendedUseId).sort(cmpUtf8),
    providesAttestations: mapProvidedAttestations(w),
    status: serviceStatus(status),
    createdAt: prevService?.createdAt ?? (created ? isoDate(created) : today),
  };
  if (status === 'suspended') service.suspendedAt = prevService?.suspendedAt ?? today;
  if (status === 'cancelled') service.revokedAt = prevService?.revokedAt ?? today;

  let supervisoryAuthority: SupervisoryAuthority | undefined;
  const sa = w.supervisoryAuthority;
  if (sa && hasContact(sa)) {
    supervisoryAuthority = {
      name: sa.legalNames[0],
      country: sa.country,
      email: asArray(sa.email),
      phone: asArray(sa.phone),
      formURI: asArray(sa.uri),
    };
  }

  const content: RecordContent = {
    sub: wrpId,
    registration_status: status,
    legalPerson: w.legalNames.length ? { legalName: w.legalNames } : undefined,
    tradeName: w.displayName,
    country: w.country,
    identifier: w.identifiers.map((i) => mapIdentifier(i, w.country)),
    infoURI: w.infoUris,
    supportURI: w.contact.supportUris,
    email: w.contact.emails,
    phone: w.contact.phones,
    services: [service],
    isPSB: w.isPublicSectorBody,
    entitlements: w.entitlements,
    subEntitlements: [],
    usesIntermediaries: [],
    isIntermediary: false,
    supervisoryAuthority,
    registryURI,
    x_source: sourceInfo(w),
  };
  return JSON.parse(JSON.stringify(content)); // drop undefined members
}

export type RecordContent = Omit<RegistrationRecordPayload, 'iss' | 'iat' | 'jti'>;

/* ---------- certificates ---------- */

export interface ParsedCertificate {
  artifact: SignedArtifact;
  fingerprint: string;
  certificateType: 'access_certificate' | 'registration_certificate';
  validFrom: string;
  validUntil?: string;
  subjectId?: string;
  /** Registration certificates only. */
  tokenId?: string;
  rc?: Record<string, unknown>;
}

const parsedCache = new Map<string, ParsedCertificate>();

/** The certificate as published in the event log (Table 7). */
export function hubCertificateArtifact(c: HubCertificate): SignedArtifact {
  if (c.certificateType === 'access_certificate') {
    const der = new X509Certificate(c.certificate.encoded).raw;
    return { media_type: 'application/pkix-cert', encoded: der.toString('base64') };
  }
  return { media_type: 'application/jwt', encoded: c.certificate.encoded.trim() };
}

/** Parses a certificate as published (cached by fingerprint). */
export function parseArtifact(a: SignedArtifact): ParsedCertificate {
  const bytes = a.media_type === 'application/pkix-cert' ? Buffer.from(a.encoded, 'base64') : Buffer.from(a.encoded, 'utf8');
  const fp = fingerprint(bytes);
  const hit = parsedCache.get(fp);
  if (hit) return hit;
  let p: ParsedCertificate;
  if (a.media_type === 'application/pkix-cert') {
    const x = new X509Certificate(bytes);
    const orgId = /organizationIdentifier=([^\n]+)/.exec(x.subject)?.[1] ?? /2\.5\.4\.97=([^\n]+)/.exec(x.subject)?.[1];
    p = {
      artifact: a,
      fingerprint: fp,
      certificateType: 'access_certificate',
      validFrom: x.validFromDate.toISOString(),
      validUntil: x.validToDate.toISOString(),
      subjectId: orgId,
    };
  } else {
    const rc = decodeJwsPayload(a.encoded);
    p = {
      artifact: a,
      fingerprint: fp,
      certificateType: 'registration_certificate',
      validFrom: new Date(Number(rc.iat) * 1000).toISOString(),
      validUntil: rc.exp != null ? new Date(Number(rc.exp) * 1000).toISOString() : undefined,
      subjectId: typeof rc.sub === 'string' ? rc.sub : undefined,
      tokenId: typeof rc.jti === 'string' ? rc.jti : undefined,
      rc,
    };
  }
  parsedCache.set(fp, p);
  return p;
}

/** undefined for a certificate that cannot be parsed. */
function parseHubCertificate(c: HubCertificate): ParsedCertificate | undefined {
  try {
    return parseArtifact(hubCertificateArtifact(c));
  } catch {
    return undefined;
  }
}

/** Table 8: revocation_reason for the reason given by the hub (CRLReason names). */
export function mapRevocationReason(r: string | undefined): RevocationReason {
  switch (r) {
    case 'cessationOfOperation':
    case 'cessation_of_operation':
      return 'cessation_of_operation';
    case 'keyCompromise':
    case 'key_compromise':
      return 'key_compromise';
    case 'superseded':
      return 'superseded';
    case 'certificateHold':
    case 'registration_suspended':
      return 'registration_suspended';
    case 'privilegeWithdrawn':
    case 'registration_cancelled':
      return 'registration_cancelled';
    default:
      // includes affiliationChanged, which Table 8 does not list; the hub's value is in x_source
      return 'unspecified';
  }
}

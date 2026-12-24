/* Types of the published representation (EN 319 486 draft V0.0.3, Annex A/B). */

export type EventType = 'certificate_issued' | 'certificate_revoked' | 'registration_recorded';
export type RegistrationStatus = 'active' | 'suspended' | 'cancelled';
export type RevocationReason =
  | 'cessation_of_operation'
  | 'key_compromise'
  | 'superseded'
  | 'registration_suspended'
  | 'registration_cancelled'
  | 'unspecified';

export interface SignedArtifact {
  media_type: 'application/pkix-cert' | 'application/jwt';
  encoded: string;
}

/** Event of the event log, as published (clause 5.6.1). */
export interface LogEvent {
  event_id: string;
  sequence_number: string;
  event_type: EventType;
  published_at: string;
  wrp_id: string;
  certificate?: SignedArtifact;
  certificate_fingerprint?: string;
  effective_at?: string;
  revocation_reason?: RevocationReason;
  registration_record?: SignedArtifact;
}

export interface MultiLangString {
  lang: string;
  content: string;
}

export interface Policy {
  policyURI: string;
  type?: string;
}

export interface WrpReference {
  identifier: string;
  serviceIdentifier?: string;
  registryURI?: string;
  name?: string;
}

export interface OfficialRecord {
  register: string;
  authority?: string;
  country?: string;
  reference?: string;
}

export interface Identifier {
  identifier: string;
  type?: string;
  country?: string;
  typeCode: string;
  semanticIdentifier: string;
  officialRecord?: OfficialRecord;
}

export interface SupervisoryAuthority {
  name?: string;
  country?: string;
  email: string[];
  phone: string[];
  formURI: string[];
}

export interface ProvidedAttestation {
  format: string;
  type: string;
  trustedAuthorities?: unknown[];
}

export interface WalletRelyingPartyService {
  serviceIdentifier?: string;
  serviceTradeName: string;
  srvDescription: MultiLangString[];
  supportURI?: string;
  email?: string;
  phone?: string;
  entitlements?: string[];
  subEntitlements?: string[];
  intendedUseIds: string[];
  providesAttestations: ProvidedAttestation[];
  issuerPolicies?: Policy[];
  usesIntermediaries?: WrpReference[];
  isIntermediary?: boolean;
  actsFor?: WrpReference[];
  status: 'active' | 'suspended' | 'revoked';
  createdAt: string;
  suspendedAt?: string;
  revokedAt?: string;
}

/** Payload of a registration record (clause A.2.15). */
export interface RegistrationRecordPayload {
  iss: string;
  iat: number;
  jti: string;
  sub: string;
  registration_status: RegistrationStatus;
  legalPerson?: { legalName: string[] };
  naturalPerson?: { givenName?: string; familyName?: string };
  tradeName?: string;
  country: string;
  identifier: Array<{
    semanticIdentifier: string;
    identifier?: string;
    type?: string;
    country?: string;
    officialRecord?: OfficialRecord;
  }>;
  infoURI?: string[];
  supportURI: string[];
  email: string[];
  phone: string[];
  services?: WalletRelyingPartyService[];
  isPSB: boolean;
  entitlements: string[];
  subEntitlements: string[];
  usesIntermediaries: WrpReference[];
  isIntermediary?: boolean;
  actsFor?: WrpReference[];
  supervisoryAuthority?: SupervisoryAuthority;
  policy?: Policy[];
  registryURI: string;
  x_source?: SourceInfo;
}

/* ---------- extensions (not part of EN 319 486) ---------- */

/** An intended use as the source register lists it. */
export interface SourceIntendedUse {
  intendedUseId: string;
  status: string;
  createdAt?: string;
  revocationDate?: string;
  purpose: MultiLangString[];
  privacyPolicy?: string;
  requestedCredentials: unknown[];
}

/** Data of the source register that the WRP data model has no element for (claim x_source of a registration record). */
export interface SourceInfo {
  /** Identifier of the WRP in the source API. */
  id: string;
  intendedUses: SourceIntendedUse[];
  /** `id` is the identifier in the source API; records of earlier versions have none. */
  providedAttestations: Array<{ id?: string; format: string; meta: Record<string, unknown>; createdAt?: string }>;
  /**
   * Certificates with a revocation date in the source, which can lie in the future. Without the
   * certificate status, so that an announced revocation taking effect does not change the record.
   */
  certificateRevocations?: SourceRevocation[];
  /** Supervisory authority without any contact data, which supervisoryAuthority of the record cannot state. */
  supervisoryAuthority?: { name: string; country: string };
}

/** Revocation of a certificate as the source register states it. */
export interface SourceRevocation {
  fingerprint: string;
  revokedAt: string;
  /** The value of the source, not mapped to Table 8. */
  reason?: string;
}

/** Result of checking a certificate against the CA certificates of the source register. */
export interface CertificateVerification {
  /** verified: signed by a CA of the source. failed: a signature is not valid. issuer_unknown: no CA certificate to check against. */
  result: 'verified' | 'failed' | 'issuer_unknown';
  reason?: string;
  /** Distinguished name of the issuing CA. */
  issuer?: string;
  /** Registration certificates: subject of the certificate that signed the JWT. */
  signer?: string;
  issuerCertificateFingerprint?: string;
  /** The certificate names the WRP it is published for. */
  subjectMatchesWrp: boolean;
}

export interface Claim {
  path: Array<string | number | null>;
  normalizedPath: string;
  values?: Array<string | number | boolean>;
}

export interface Credential {
  format: string;
  meta: { vct_values?: string[]; doctype_value?: string };
  claims: Claim[];
}

export interface IntendedUse {
  intendedUseIdentifier: string;
  wrpId: string;
  status: 'active' | 'historic';
  purpose: MultiLangString[];
  privacyPolicy: Policy[];
  credentials: Credential[];
  createdAt: string;
  revokedAt?: string;
  firstRegisteredAt: string;
  lastConfirmedAt: string;
  certificateFingerprints: string[];
  currentCertificateFingerprints: string[];
  links: Record<string, string>;
  /** What the source register says about this intended use. */
  x_source?: { status: string; createdAt?: string; revocationDate?: string };
}

export interface Certificate {
  certificateType: 'access_certificate' | 'registration_certificate';
  certificateFingerprint: string;
  status: 'valid' | 'not_valid_yet' | 'expired' | 'revoked';
  validFrom: string;
  validUntil?: string;
  issuedAt: string;
  issuedEventId: string;
  issuedSequenceNumber: string;
  revokedAt?: string;
  revokedEventId?: string;
  revokedSequenceNumber?: string;
  revocationReason?: RevocationReason;
  intendedUseIdentifier?: string;
  tokenId?: string;
  certificate: { mediaType: string; encoded: string };
  x_verification?: CertificateVerification;
  /** Revocation date and reason as the source register gives them; a date in the future is an announced revocation. */
  x_source?: { revokedAt: string; revocationReason?: string };
}

export interface RegistrationRecordEntry {
  recordFingerprint: string;
  registrationStatus: RegistrationStatus;
  recordedAt: string;
  eventId: string;
  sequenceNumber: string;
  record: { mediaType: 'application/jwt'; encoded: string };
}

export interface WalletRelyingParty {
  wrpId: string;
  tradeName?: string;
  legalPerson?: { legalName: string[] };
  naturalPerson?: { givenName?: string; familyName?: string };
  country?: string;
  identifier: Identifier[];
  infoURI: string[];
  supportURI: string[];
  email: string[];
  phone: string[];
  services: WalletRelyingPartyService[];
  entitlements: string[];
  subEntitlements: string[];
  isPSB: boolean;
  usesIntermediaries: WrpReference[];
  actsFor: WrpReference[];
  isIntermediary: boolean;
  supervisoryAuthority?: SupervisoryAuthority;
  policy?: Policy[];
  registryURI: string;
  createdAt: string;
  revokedAt?: string;
  status: RegistrationStatus | 'historic';
  firstRegisteredAt: string;
  lastUpdatedAt: string;
  lastSequenceNumber: string;
  intendedUses: IntendedUse[];
  certificates: Certificate[];
  registrationRecords: RegistrationRecordEntry[];
  links: Record<string, string>;
  x_source?: {
    id: string;
    /**
     * Earliest time the source data carries for this WRP (creation of an intended use or a
     * provided attestation, start of validity of a certificate): it was registered no later.
     */
    earliestKnownAt?: string;
    /** All intended uses of the source, also those without a registration certificate. */
    intendedUses: Array<SourceIntendedUse & { certificateBacked: boolean }>;
    providedAttestations: SourceInfo['providedAttestations'];
    supervisoryAuthority?: SourceInfo['supervisoryAuthority'];
  };
}

export interface Snapshot {
  log_id: string;
  log_epoch: number;
  as_of_sequence: string;
  evaluated_at: string;
  rules_version: number;
}

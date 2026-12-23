/** Shapes of the transparency API, as far as this project reads them. */
export interface RawText {
  lang: string;
  value: string;
}

export interface RawCredentialMeta {
  vctValues?: string[];
  doctypeValue?: string;
}

export interface RawRequestedCredential {
  format: string;
  meta?: RawCredentialMeta;
  claims?: { path?: unknown[] }[];
}

export interface RawIntendedUse {
  intendedUseId: string;
  status: string;
  purpose?: RawText[];
  privacyPolicy?: string | null;
  createdAt: string;
  revocationDate?: string | null;
  requestedCredentials?: RawRequestedCredential[];
}

export interface RawProvidedAttestation {
  id: string;
  createdAt: string;
  format: string;
  meta?: RawCredentialMeta;
}

export interface RawCertificate {
  status: string;
  validFrom: string;
  validUntil: string;
  revokedAt?: string | null;
  revocationReason?: string | null;
  certificateType?: string;
  intendedUseId?: string | null;
  tokenId?: string;
  /** Replaced by the crawler with a SHA-256 of `encoded`, to keep snapshots small. */
  certificate?: { mediaType?: string; encoded?: string; sha256?: string };
}

export interface RawRelyingParty {
  id: string;
  displayName: string;
  legalNames?: string[];
  country?: string;
  identifiers?: { typeUri: string; value: string }[];
  infoUris?: string[];
  contact?: { supportUris?: string[]; emails?: string[]; phones?: string[] };
  serviceDescriptions?: RawText[];
  entitlements?: string[];
  isPublicSectorBody?: boolean;
  supervisoryAuthority?: {
    legalNames?: string[];
    country?: string;
    email?: string;
    phone?: string;
    uri?: string;
  } | null;
  status: string;
  providedAttestations?: RawProvidedAttestation[];
  intendedUses?: RawIntendedUse[];
  certificates?: RawCertificate[];
}

/** One stored crawl. */
export interface Snapshot {
  syncedAt: string;
  crawledAt: string;
  source: string;
  total: number;
  data: RawRelyingParty[];
}

/** Normalised model the viewer reads. */
export interface Text {
  en?: string;
  de?: string;
}

export interface Claim {
  /** The path exactly as registered. */
  raw: string[];
  /** Canonical path within the credential family, segments joined by `/`. */
  path: string;
  /** `<family>|<path>`: identifies the field across all credential types of a family. */
  key: string;
  /** The registered path had to be repaired to read it (several names in one segment, dots, quotes). */
  repaired: boolean;
}

export interface RequestedCredential {
  format: string;
  rawType: string;
  type: string;
  family: string;
  claims: Claim[];
}

export interface IntendedUse {
  id: string;
  status: string;
  createdAt: string;
  revokedAt: string | null;
  purpose: Text;
  privacyPolicy: string | null;
  categories: string[];
  credentials: RequestedCredential[];
}

export interface ProvidedAttestation {
  id: string;
  createdAt: string;
  format: string;
  rawType: string;
  type: string;
  family: string;
}

export interface Certificate {
  kind: string;
  status: string;
  validFrom: string;
  validUntil: string;
  revokedAt: string | null;
  reason: string | null;
  intendedUseId: string | null;
  fingerprint: string | null;
}

export interface Authority {
  name: string;
  uri: string | null;
  email: string | null;
  phone: string | null;
}

export interface RelyingParty {
  id: string;
  name: string;
  legalNames: string[];
  country: string;
  isPublic: boolean;
  entitlements: string[];
  status: string;
  description: Text;
  infoUris: string[];
  supportUris: string[];
  emails: string[];
  phones: string[];
  authority: Authority | null;
  provides: ProvidedAttestation[];
  uses: IntendedUse[];
  certificates: Certificate[];
  roles: { issuer: boolean; verifier: boolean };
}

export interface Family {
  id: string;
  label: string;
  labelDe?: string;
  description?: string;
  descriptionDe?: string;
  types: string[];
}

export type EventKind =
  | 'rp-first-seen'
  | 'rp-added'
  | 'rp-removed'
  | 'rp-status'
  | 'use-registered'
  | 'use-removed'
  | 'use-status'
  | 'attestation-registered'
  | 'attestation-removed'
  | 'certificate-revoked'
  /** The register gives a revocation date after its own sync time: announced, not yet in effect. */
  | 'certificate-revocation-scheduled';

export interface RegisterEvent {
  /** ISO timestamp, or the snapshot date for changes only a snapshot comparison can see. */
  at: string;
  kind: EventKind;
  /** `register`: read from a date in the register. `snapshot`: found by comparing two crawls. */
  source: 'register' | 'snapshot';
  rpId: string;
  rpName: string;
  /** Set for events about one intended use, so the viewer can show its purpose in the chosen language. */
  useId?: string;
  detail: string;
}

export interface QualityIssue {
  rule: string;
  rpId: string;
  rpName: string;
  useId?: string;
  detail: string;
}

export interface Register {
  syncedAt: string;
  generatedAt: string;
  snapshots: string[];
  families: Family[];
  claimAliases: Record<string, string>;
  rps: RelyingParty[];
  events: RegisterEvent[];
  quality: QualityIssue[];
}

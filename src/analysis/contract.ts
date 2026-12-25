/**
 * Shapes of the analysis resources under /x, which the EUDI Hub Monitor reads.
 * Types only and without imports: the monitor (monitor/src/lib/contract.ts) takes them from here.
 * A change that breaks a reader raises API_VERSION on both sides, an addition API_REVISION.
 *
 * None of this is register data as such: credential families, field names and purpose
 * categories are the rules of this service. `meta.rulesVersion` names their version.
 *
 *   GET /x/vocabulary                                     Answer<Vocabulary>
 *   GET /x/stats/overview?extended=                       Answer<OverviewStats>
 *   GET /x/stats/credentials                              Answer<CredentialsStats>
 *   GET /x/stats/credential?id=<family>                   Answer<CredentialStats>, 404 for an unknown family
 *   GET /x/stats/fields?family=                           Answer<FieldsStats>, an unknown or absent family falls back to pid
 *   GET /x/stats/field?key=<family|path>                  Answer<FieldStats>, 404 when no intended use asks for it
 *   GET /x/stats/combinations?family=                     Answer<CombinationsStats>, same fallback
 *   GET /x/stats/ecosystem                                Answer<EcosystemStats>
 *   GET /x/uses?family=&category=&field=&offset=&limit=   Answer<Page<UseView>>
 *   GET /x/search?q=&<filters>&offset=&limit=             Answer<Page<SearchHit>>
 *   GET /x/search/options                                 Answer<SearchOptions>
 *   GET /x/search.csv?q=&<filters>&lang=                  text/csv, one line per matching intended use, not cut
 *   GET /x/parties/{id}                                   Answer<Party>, id is the hub's id; 404 when not registered now
 *   GET /x/changes?topic=&kind=&month=&party=&extended=&offset=&limit=   Answer<Changes>
 *   GET /x/quality                                        Answer<Quality>
 *   GET /x/quality/findings?rule=&offset=&limit=          Answer<Page<Finding>>
 *
 * Always application/json, for the latest register state only. Lists that grow with the
 * number of parties are cut and carry their full `total`.
 *
 * `extended=true` adds the kinds of events that came with revision 2 (EXTENDED_KINDS). Readers of
 * revision 1 have no names for them, so they are only given to those that ask.
 */

/** Text in the languages the register has. */
export interface Text {
  en?: string;
  de?: string;
}

/** A label of this service, always in both languages. */
export interface Label {
  en: string;
  de: string;
}

export interface Meta {
  apiVersion: number;
  /** Raised when something is added to the contract; a reader that needs it asks for at least this revision. */
  apiRevision: number;
  /** Changes whenever any answer can change. Two answers with the same value fit together. */
  state: string;
  /** Time of the hub's register state. */
  hubSyncedAt: string;
  /** When the history of changes begins. */
  historySince: string;
  /** How many different register states were recorded since then. */
  recordedStates: number;
  rulesVersion: number;
}

export interface Answer<T> {
  meta: Meta;
  data: T;
}

export interface Page<T> {
  total: number;
  offset: number;
  limit: number;
  items: T[];
}

export interface PartyRef {
  id: string;
  name: string;
}

/** The first parties of a list; `total` counts all of them. */
export interface PartyList {
  total: number;
  items: PartyRef[];
}

export type Role = 'verifier' | 'issuer' | 'both' | 'none';

/* ---------- vocabulary ---------- */

export type FieldGroup = 'name' | 'birth' | 'age' | 'address' | 'document' | 'other';

export interface FamilyInfo {
  id: string;
  label: Label;
  description?: Text;
  types: string[];
}

export interface FieldInfo {
  /** `<family>|<path>` */
  key: string;
  label: Label;
  /** False when the label is only the registered path. */
  named: boolean;
  group: FieldGroup;
  /** Keys of the fields a whole entry such as `address` holds. */
  parts?: string[];
}

/** Resources of this service that are for people, as absolute URLs: on the monitor's host name if there is one. */
export interface ServiceLinks {
  /** Atom feed of new attestation requests; takes `identifier` (a wrpId) and `credentialMeta` (a type, repeatable). */
  requestsFeed: string;
  /** The form to be notified about them; takes `identifier` and `type` (repeatable). Null while notifications are off. */
  subscribe: string | null;
  /** The search as a table; takes the filters of /x/search and `lang`. */
  searchCsv: string;
  /** The privacy notice; null when the operator has given none. */
  privacy: string | null;
}

/** What only the operator can say in the monitor's privacy notice (/api/privacy on its host name, not under /x). */
export interface PrivacyNotice {
  operator: string;
  address: string;
  email: string;
  /** Contact of the data protection officer. */
  officer: string | null;
  /** The supervisory authority responsible for the operator. */
  authority: string | null;
  /** Null: a server of the operator's own. */
  hosting: string | null;
  /** Null: no e-mails are sent. */
  mail: { provider: string; logDays: number } | null;
  /** Null: no provider processes data outside the EU/EEA. */
  transfer: { en: string; de: string } | null;
  logDays: number;
  /** Null: there are no access logs. */
  accessLogDays: number | null;
}

export interface Vocabulary {
  links: ServiceLinks;
  /** In the order the data quality page lists them. */
  families: FamilyInfo[];
  /** Every field some intended use reaches or registers, and every whole entry with its parts. */
  fields: FieldInfo[];
  /** Plain names by path, for fields that are not in `fields` (any more). */
  fieldNames: Record<string, Label>;
  /** In their fixed order, `other` last. */
  categories: { id: string; label: Label }[];
  /** In the order the data quality page lists them. */
  qualityRules: { id: string; label: Label }[];
  /** `<family>|<registered name>` to the path it is counted under. */
  claimAliases: Record<string, string>;
}

/* ---------- intended uses and events ---------- */

export interface CredentialView {
  format: string;
  type: string;
  family: string;
  /** Field keys as registered, whole entries not expanded. */
  claims: string[];
}

export interface UseView {
  id: string;
  party: PartyRef;
  status: string;
  createdAt: string;
  purpose: Text;
  privacyPolicy: string | null;
  categories: string[];
  credentials: CredentialView[];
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
  | 'certificate-revocation-scheduled'
  /** Only with `extended`: the party asks for a credential of this family for the first time. */
  | 'credential-requested'
  /** Only with `extended`: name, contact or other details of the party are different. */
  | 'rp-changed';

/** `request` only with `extended`. */
export type Topic = 'certificate' | 'removed' | 'use' | 'attestation' | 'party' | 'request';

export type PartyDetail =
  | 'name'
  | 'legalNames'
  | 'country'
  | 'sector'
  | 'entitlements'
  | 'description'
  | 'infoUris'
  | 'supportUris'
  | 'emails'
  | 'phones'
  | 'authority';

export interface DetailChange {
  detail: PartyDetail;
  /** The values that went and came. Not given for descriptions, email addresses and phone numbers. */
  removed?: string[];
  added?: string[];
}

export interface EventView {
  at: string;
  kind: EventKind;
  /** `register`: a date the register gives. `snapshot`: found by comparing two register states. */
  source: 'register' | 'snapshot';
  party: PartyRef;
  /** Purpose of the intended use, for events about one use without another detail. */
  purpose?: Text;
  detail: string;
  /** For `credential-requested`; `detail` has the type. */
  family?: string;
  /** For `rp-changed`; `detail` lists what is different. */
  changes?: DetailChange[];
}

/* ---------- statistics ---------- */

export interface FamilyCount {
  id: string;
  /** Parties that ask for it. */
  requestedBy: number;
  /** Intended uses that name it. */
  uses: number;
  /** Parties that declare to issue it. */
  providedBy: number;
}

export interface FieldCount {
  key: string;
  uses: number;
  parties: number;
  /** Parties that reach the field only by asking for the whole entry above it. */
  viaWhole: number;
}

export interface OverviewStats {
  parties: number;
  roles: Record<Role, number>;
  publicParties: number;
  uses: number;
  usesLast7Days: number;
  credentialKinds: number;
  /** Credentials somebody asks for, by demand. */
  requested: FamilyCount[];
  /** The ten most requested fields of the most requested credential. */
  topFields: FieldCount[];
  /** Parties per purpose category, most first, without empty ones. */
  categories: { id: string; parties: number }[];
  /** Intended uses by the week (Monday, YYYY-MM-DD) they were created in, without gaps. */
  weeks: { week: string; uses: number; partial: boolean }[];
  /** The latest 12 events that are not in the future. */
  latestEvents: EventView[];
  totalEvents: number;
}

export interface CredentialsStats {
  /** Parties that ask for any credential. */
  verifiers: number;
  /** By demand, also those nobody asks for. */
  families: (FamilyCount & { formats: string[]; types: number; topFields: string[]; issuers: PartyList })[];
}

export interface CredentialStats extends FamilyCount {
  types: { type: string; formats: string[]; requested: number; provided: number }[];
  issuers: PartyList;
  fields: FieldCount[];
  /** Other credentials named in the same intended use, by demand. */
  together: { id: string; parties: number }[];
  /** Intended uses by purpose category; the rest of a cut list is in /x/uses?family=&category=. */
  purposes: { category: string; uses: Page<UseView> }[];
}

export interface MedianOf {
  median: number;
  uses: number;
}

export interface FieldsStats {
  /** The family the answer is for. */
  family: string;
  /** Credentials somebody asks for, by demand: the choices for `family`. */
  families: string[];
  /** Fields per intended use, across all credentials. */
  sizes: { all: MedianOf; public: MedianOf; private: MedianOf; max: number; ageOnly: number };
  /** Intended uses that ask for 1, 2, 3 … fields. */
  histogram: number[];
  /** Fields of the family, most requested first. */
  fields: FieldCount[];
  /** Parties that ask for the family. */
  askers: number;
  /** The fields (keys) the columns of the three tables below stand for. */
  columns: string[];
  /** Parties by number of fields they ask for; `asks` holds positions in `columns`. */
  parties: { total: number; items: (PartyRef & { asks: number[] })[] };
  /** `counts` has one number of parties per column. Without rows that have no parties. */
  byCategory: { category: string; parties: number; counts: number[] }[];
  bySector: { sector: 'public' | 'private'; parties: number; counts: number[] }[];
  smallest: UseView[];
  largest: { party: PartyRef; purpose: Text; size: number }[];
}

export interface FieldStats {
  key: string;
  family: string;
  parties: number;
  /** Parties that ask for any field of the family. */
  familyParties: number;
  viaWhole: number;
  /** Other fields asked for in the same intended use, most parties first. */
  together: { key: string; parties: number }[];
  /** The rest of a cut list is in /x/uses?field=. */
  uses: Page<UseView>;
}

export interface CombinationsStats {
  family: string;
  families: string[];
  usesWithCredential: number;
  usesWithOne: number;
  combos: { id: string; families: string[]; uses: number; parties: number }[];
  /** The most requested fields of the family: rows and columns of `matrix`. */
  fields: FieldCount[];
  /** Parties that ask for both the row's and the column's field in one intended use. */
  matrix: number[][];
  pairs: { x: string; y: string; parties: number; ofX: number; ofY: number }[];
}

export interface EcosystemStats {
  /** By demand. */
  families: (FamilyCount & { issuers: PartyList; askers: PartyList })[];
  graph: {
    parties: PartyRef[];
    /** `party` is a position in `parties`. */
    edges: { party: number; family: string; kind: 'issues' | 'asks' }[];
    /** Parties with a connection that are left out because the graph would be too large. */
    hidden: number;
    /** Parties that name no credential at all. */
    unlinked: PartyList;
  };
  /** Parties per supervisory authority, most first; null for those that name none. */
  authorities: { name: string | null; parties: number }[];
  roles: { role: Role; public: number; private: number }[];
  /** Entitled to issue but declaring nothing, or the other way round. */
  mismatched: number;
  certificates: {
    kinds: { kind: string; total: number; valid: number; revoked: number }[];
    revoked: number;
    unspecified: number;
    reasons: { reason: string; certificates: number }[];
    /** Valid certificates by the month they expire in, without gaps. */
    expiry: { month: string; certificates: number }[];
    firstExpiry: string | null;
    /** Valid certificates that expire within 90 days of the register state, soonest first. */
    expiring: { total: number; items: { party: PartyRef; kind: string; validUntil: string }[] };
  };
}

/* ---------- search and parties ---------- */

/** Filters of /x/search; a value nothing matches gives no results, never an error. */
export interface SearchFilters {
  q?: string;
  /** verifier, issuer, both, none, verifier-only, issuer-only */
  role?: string;
  /** public, private */
  sector?: string;
  authority?: string;
  /** Asked for or issued. */
  family?: string;
  asks?: string;
  issues?: string;
  category?: string;
  /** YYYY-MM */
  changed?: string;
  /** A data quality rule. */
  finding?: string;
  field?: string;
  /** A second field in the same intended use as `field`. */
  with?: string;
  /** The exact set of credentials of one intended use: family ids, sorted, joined by a space. */
  combo?: string;
}

export interface SearchHit {
  id: string;
  name: string;
  role: Role;
  isPublic: boolean;
  description: Text;
  /** Families it declares to issue. */
  issues: string[];
  /** All intended uses of the party. */
  totalUses: number;
  /** Matching intended uses; those that ask for the same credentials and fields are one group. At most three. */
  groups: { use: UseView; size: number; otherPurposes: Text[] }[];
  /** There are more intended uses than the groups show. */
  more: boolean;
}

export interface SearchOptions {
  /** By demand; the client offers those asked for or issued where that matters. */
  families: FamilyCount[];
  authorities: string[];
  /** YYYY-MM, newest first. */
  months: string[];
  findings: string[];
  fields: string[];
  combos: { id: string; families: string[] }[];
}

export interface PartyCertificate {
  kind: string;
  status: string;
  validFrom: string;
  validUntil: string;
  revokedAt: string | null;
  reason: string | null;
  intendedUseId: string | null;
}

export interface Party {
  id: string;
  /** The party's identifier in its certificates and in the resources of EN 319 486. */
  wrpId: string;
  name: string;
  legalNames: string[];
  country: string;
  isPublic: boolean;
  role: Role;
  entitlements: string[];
  status: string;
  description: Text;
  infoUris: string[];
  supportUris: string[];
  emails: string[];
  phones: string[];
  authority: { name: string; uri: string | null; email: string | null; phone: string | null } | null;
  provides: { format: string; type: string; family: string; createdAt: string }[];
  uses: UseView[];
  certificates: PartyCertificate[];
  /** Parties in the register with the same role, and in the same sector, this one included. */
  sameRole: number;
  sameSector: number;
}

/* ---------- changes and data quality ---------- */

export interface Changes {
  /** Months with events that meet the filters, newest first. */
  months: {
    /** YYYY-MM */
    month: string;
    total: number;
    /** Parties registered now that have an event of any kind in the month, whatever the filters and `extended`. */
    parties: number;
    /** Most first. */
    topics: { topic: Topic; total: number }[];
  }[];
  /** Newest first. */
  events: Page<EventView>;
  /** Choices for the filters, from all events. */
  options: { topics: Topic[]; kinds: EventKind[]; months: string[] };
}

export interface Finding {
  party: PartyRef;
  detail: string;
}

export interface Quality {
  /** Rules with findings. The rest of a cut list is in /x/quality/findings?rule=. */
  rules: { rule: string; parties: number; findings: Page<Finding> }[];
}

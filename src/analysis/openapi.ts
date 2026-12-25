/* OpenAPI description of the analysis resources; the shapes are those of contract.ts. */

type Schema = Record<string, unknown>;

const NOT_EN = 'Not part of EN 319 486.';
const OWN_READING =
  'The groupings, names, categories and rules are those of this service, not register content; the answer is therefore never a signed statement. For the latest register state only.';

const str: Schema = { type: 'string' };
const int: Schema = { type: 'integer', minimum: 0 };
const bool: Schema = { type: 'boolean' };
const nullable: Schema = { type: ['string', 'null'] };
const ref = (name: string): Schema => ({ $ref: `#/components/schemas/XAnalysis${name}` });
const list = (items: Schema): Schema => ({ type: 'array', items });
const oneOf = (...values: string[]): Schema => ({ type: 'string', enum: values });
const described = (schema: Schema, description: string): Schema => ({ ...schema, description });

/** An object with these members; the ones named after them can be absent. */
function obj(properties: Record<string, Schema>, ...optional: string[]): Schema {
  return { type: 'object', required: Object.keys(properties).filter((k) => !optional.includes(k)), properties };
}

const page = (items: Schema): Schema => obj({ total: int, offset: int, limit: { type: 'integer', minimum: 1 }, items: list(items) });

const familyCount = {
  id: described(str, 'Credential family.'),
  requestedBy: described(int, 'Parties that ask for it.'),
  uses: described(int, 'Intended uses that name it.'),
  providedBy: described(int, 'Parties that declare to issue it.'),
};
const role = oneOf('verifier', 'issuer', 'both', 'none');
const topic = oneOf('certificate', 'removed', 'use', 'attestation', 'party', 'request');
const KINDS = [
  'rp-first-seen',
  'rp-added',
  'rp-removed',
  'rp-status',
  'use-registered',
  'use-removed',
  'use-status',
  'attestation-registered',
  'attestation-removed',
  'certificate-revoked',
  'certificate-revocation-scheduled',
  'credential-requested',
  'rp-changed',
];
const DETAILS = ['name', 'legalNames', 'country', 'sector', 'entitlements', 'description', 'infoUris', 'supportUris', 'emails', 'phones', 'authority'];
const medianOf = obj({ median: { type: 'number' }, uses: int });
const month: Schema = { type: 'string', pattern: '^\\d{4}-\\d{2}$' };

const SCHEMAS: Record<string, Schema> = {
  Meta: obj({
    apiVersion: described(int, 'Raised by a change that breaks a reader.'),
    apiRevision: described(int, 'Raised by an addition.'),
    state: described(str, 'Changes whenever any answer can change. Two answers with the same value fit together.'),
    hubSyncedAt: described(str, "Time of the hub's register state. What is in effect, expiring or recent is counted from it."),
    historySince: described(str, 'When the history of changes begins.'),
    recordedStates: described(int, 'How many different register states were recorded since then.'),
    rulesVersion: described(int, 'Version of the groupings and rules of this service.'),
  }),
  Text: described(obj({ en: str, de: str }, 'en', 'de'), 'Text in the languages the register has.'),
  Label: obj({ en: str, de: str }),
  PartyRef: obj({ id: described(str, 'Identifier of the party in the source API.'), name: str }),
  PartyList: described(obj({ total: int, items: list(ref('PartyRef')) }), 'The first parties of a list; `total` counts all of them.'),
  UseView: described(
    obj({
      id: str,
      party: ref('PartyRef'),
      status: str,
      createdAt: str,
      purpose: ref('Text'),
      privacyPolicy: nullable,
      categories: described(list(str), 'Purpose categories, found by keywords.'),
      credentials: list(obj({ format: str, type: str, family: str, claims: described(list(str), 'Field keys (`<family>|<path>`) as registered.') })),
    }),
    'An intended use.',
  ),
  EventView: obj(
    {
      at: str,
      kind: oneOf(...KINDS),
      source: described(oneOf('register', 'snapshot'), 'register: a date the register gives. snapshot: found by comparing two register states.'),
      party: ref('PartyRef'),
      purpose: ref('Text'),
      detail: str,
      family: described(str, 'Credential family, for credential-requested; `detail` has the type.'),
      changes: described(
        list(obj({ detail: oneOf(...DETAILS), removed: list(str), added: list(str) }, 'removed', 'added')),
        'What is different, for rp-changed. The values are not repeated for descriptions, email addresses and phone numbers.',
      ),
    },
    'purpose',
    'family',
    'changes',
  ),
  FamilyCount: obj(familyCount),
  FieldCount: obj({ key: str, uses: int, parties: int, viaWhole: described(int, 'Parties that reach the field only by asking for the whole entry above it.') }),
  Finding: obj({ party: ref('PartyRef'), detail: str }),
  SearchHit: obj({
    id: str,
    name: str,
    role,
    isPublic: bool,
    description: ref('Text'),
    issues: described(list(str), 'Credential families it declares to issue.'),
    totalUses: int,
    groups: described(
      list(obj({ use: ref('UseView'), size: int, otherPurposes: list(ref('Text')) })),
      'Matching intended uses, at most three groups; those that ask for the same credentials and fields are one group.',
    ),
    more: described(bool, 'There are more intended uses than the groups show.'),
  }),
};

const VOCABULARY = obj({
  links: described(
    obj({
      requestsFeed: described(str, 'Atom feed of new attestation requests.'),
      subscribe: described(nullable, 'Form to be notified about them, with the parameters identifier and type (repeatable); null while notifications are off.'),
      searchCsv: str,
      privacy: described(nullable, 'The privacy notice; null when there is none.'),
    }),
    'Resources for people, as absolute URLs.',
  ),
  families: described(list(obj({ id: str, label: ref('Label'), description: ref('Text'), types: list(str) }, 'description')), 'Credential families and the types each stands for.'),
  fields: list(
    obj(
      {
        key: str,
        label: ref('Label'),
        named: described(bool, 'False when the label is only the registered path.'),
        group: oneOf('name', 'birth', 'age', 'address', 'document', 'other'),
        parts: described(list(str), 'Keys of the fields a whole entry such as `address` holds.'),
      },
      'parts',
    ),
  ),
  categories: list(obj({ id: str, label: ref('Label') })),
  qualityRules: list(obj({ id: str, label: ref('Label') })),
  fieldNames: described({ type: 'object', additionalProperties: ref('Label') }, 'Plain names by path, for fields that are not in `fields` (any more).'),
  claimAliases: described({ type: 'object', additionalProperties: str }, '`<family>|<registered name>` to the path it is counted under.'),
});

const OVERVIEW = obj({
  parties: int,
  roles: obj({ verifier: int, issuer: int, both: int, none: int }),
  publicParties: int,
  uses: int,
  usesLast7Days: int,
  credentialKinds: int,
  requested: list(ref('FamilyCount')),
  topFields: list(ref('FieldCount')),
  categories: list(obj({ id: str, parties: int })),
  weeks: list(obj({ week: described(str, 'Monday, YYYY-MM-DD.'), uses: int, partial: bool })),
  latestEvents: list(ref('EventView')),
  totalEvents: int,
});

const CREDENTIALS = obj({
  verifiers: described(int, 'Parties that ask for any credential.'),
  families: list(obj({ ...familyCount, formats: list(str), types: int, topFields: list(str), issuers: ref('PartyList') })),
});

const CREDENTIAL = obj({
  ...familyCount,
  types: list(obj({ type: str, formats: list(str), requested: int, provided: int })),
  issuers: ref('PartyList'),
  fields: list(ref('FieldCount')),
  together: described(list(obj({ id: str, parties: int })), 'Other credentials named in the same intended use.'),
  purposes: described(list(obj({ category: str, uses: page(ref('UseView')) })), 'The first 50 intended uses of each category; the rest is in /x/uses.'),
});

const row = { parties: int, counts: described(list(int), 'One number of parties per column.') };
const FIELDS = obj({
  family: str,
  families: described(list(str), 'The choices for `family`.'),
  sizes: described(obj({ all: medianOf, public: medianOf, private: medianOf, max: int, ageOnly: int }), 'Fields per intended use, across all credentials.'),
  histogram: described(list(int), 'Intended uses that ask for 1, 2, 3 … fields.'),
  fields: list(ref('FieldCount')),
  askers: int,
  columns: list(str),
  parties: described(obj({ total: int, items: list(obj({ id: str, name: str, asks: described(list(int), 'Positions in `columns`.') })) }), 'The 100 parties that ask for the most fields.'),
  byCategory: list(obj({ category: str, ...row })),
  bySector: list(obj({ sector: oneOf('public', 'private'), ...row })),
  smallest: list(ref('UseView')),
  largest: list(obj({ party: ref('PartyRef'), purpose: ref('Text'), size: int })),
});

const FIELD = obj({
  key: str,
  family: str,
  parties: int,
  familyParties: int,
  viaWhole: int,
  together: list(obj({ key: str, parties: int })),
  uses: described(page(ref('UseView')), 'The first 50; the rest is in /x/uses?field=.'),
});

const COMBINATIONS = obj({
  family: str,
  families: list(str),
  usesWithCredential: int,
  usesWithOne: int,
  combos: list(obj({ id: str, families: list(str), uses: int, parties: int })),
  fields: described(list(ref('FieldCount')), 'Rows and columns of `matrix`, at most 16.'),
  matrix: described(list(list(int)), 'Parties that ask for both fields in one intended use.'),
  pairs: described(list(obj({ x: str, y: str, parties: int, ofX: int, ofY: int })), 'The 20 most frequent pairs.'),
});

const ECOSYSTEM = obj({
  families: list(obj({ ...familyCount, issuers: ref('PartyList'), askers: ref('PartyList') })),
  graph: obj({
    parties: described(list(ref('PartyRef')), 'At most 200, those with the most connections.'),
    edges: list(obj({ party: described(int, 'Position in `parties`.'), family: str, kind: oneOf('issues', 'asks') })),
    hidden: described(int, 'Connected parties that are left out.'),
    unlinked: ref('PartyList'),
  }),
  authorities: list(obj({ name: nullable, parties: int })),
  roles: list(obj({ role, public: int, private: int })),
  mismatched: described(int, 'Entitled to issue but declaring nothing, or the other way round.'),
  certificates: obj({
    kinds: list(obj({ kind: str, total: int, valid: int, revoked: int })),
    revoked: int,
    unspecified: int,
    reasons: list(obj({ reason: str, certificates: int })),
    expiry: list(obj({ month, certificates: int })),
    firstExpiry: nullable,
    expiring: described(obj({ total: int, items: list(obj({ party: ref('PartyRef'), kind: str, validUntil: str })) }), 'Valid certificates that expire within 90 days, the first 100.'),
  }),
});

const PARTY = obj({
  id: str,
  wrpId: described(str, 'Identifier of the party in its certificates and in /wrp.'),
  name: str,
  legalNames: list(str),
  country: str,
  isPublic: bool,
  role,
  entitlements: list(str),
  status: str,
  description: ref('Text'),
  infoUris: list(str),
  supportUris: list(str),
  emails: list(str),
  phones: list(str),
  authority: { oneOf: [{ type: 'null' }, obj({ name: str, uri: nullable, email: nullable, phone: nullable })] },
  provides: list(obj({ format: str, type: str, family: str, createdAt: str })),
  uses: list(ref('UseView')),
  certificates: list(
    obj({
      kind: str,
      status: str,
      validFrom: str,
      validUntil: str,
      revokedAt: described(nullable, 'As the source gives it; a date after `meta.hubSyncedAt` is an announced revocation.'),
      reason: nullable,
      intendedUseId: nullable,
    }),
  ),
  sameRole: described(int, 'Parties with the same role, this one included.'),
  sameSector: described(int, 'Parties in the same sector, this one included.'),
});

const SEARCH_OPTIONS = obj({
  families: list(ref('FamilyCount')),
  authorities: list(str),
  months: list(month),
  findings: list(str),
  fields: list(str),
  combos: list(obj({ id: str, families: list(str) })),
});

const CHANGES = obj({
  months: described(
    list(
      obj({
        month,
        total: int,
        parties: described(int, 'Parties registered now that have an event in the month, whatever the filters.'),
        topics: list(obj({ topic, total: int })),
      }),
    ),
    'Months with events that meet the filters, newest first.',
  ),
  events: described(page(ref('EventView')), 'Newest first.'),
  options: described(obj({ topics: list(topic), kinds: list(oneOf(...KINDS)), months: list(month) }), 'Choices for the filters, from all events.'),
});

const QUALITY = obj({
  rules: described(list(obj({ rule: str, parties: int, findings: page(ref('Finding')) })), 'Rules with findings, with the first 100 of each; the rest is in /x/quality/findings.'),
});

const query = (name: string, description: string, required = false) => ({ name, in: 'query', ...(required ? { required } : {}), schema: str, description });
const FAMILY = query('family', 'Credential family (see /x/vocabulary). An unknown or absent one falls back to `pid`.');
const EXTENDED = {
  name: 'extended',
  in: 'query',
  schema: { type: 'boolean', default: false },
  description: 'true: also the kinds credential-requested (a party asks for a credential for the first time) and rp-changed (its details are different), which came with `meta.apiRevision` 2.',
};
const paging = (dflt: number, max: number) => [
  { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 }, description: 'Entries to skip.' },
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, default: dflt }, description: `Entries to return. A larger value than ${max} is taken as ${max}.` },
];

const SEARCH_FILTERS = [
  query('q', 'Search text; every word must match. Cut after 200 characters.'),
  query('role', 'verifier, issuer, both, none, verifier-only or issuer-only.'),
  query('sector', 'public or private.'),
  query('authority', 'Name of the supervisory authority.'),
  query('family', 'Credential family it asks for or issues.'),
  query('asks', 'Credential family it asks for.'),
  query('issues', 'Credential family it declares to issue.'),
  query('category', 'Purpose category; with `asks`, of the same intended use.'),
  query('changed', 'Month (YYYY-MM) with an event of the party in /x/changes, of any kind, also those of `extended`.'),
  query('finding', 'Data quality rule the party has a finding of.'),
  query('field', 'Field key the party asks for.'),
  query('with', 'A second field key, in the same intended use as `field`.'),
  query('combo', 'Exact set of credentials of one intended use: family ids, sorted, joined by a space.'),
];

interface Resource {
  path: string;
  operationId: string;
  summary: string;
  description?: string;
  parameters?: unknown[];
  data: Schema;
  /** Not JSON: the media type and what it holds. */
  file?: { type: string; description: string };
  notFound?: string;
}

const RESOURCES: Resource[] = [
  { path: '/x/vocabulary', operationId: 'xVocabulary', summary: 'Names and groupings the analysis uses', data: VOCABULARY },
  { path: '/x/stats/overview', operationId: 'xStatsOverview', summary: 'Numbers of the register at a glance', parameters: [EXTENDED], data: OVERVIEW },
  { path: '/x/stats/credentials', operationId: 'xStatsCredentials', summary: 'Every credential family: who asks for it and who issues it', data: CREDENTIALS },
  {
    path: '/x/stats/credential',
    operationId: 'xStatsCredential',
    summary: 'One credential family',
    parameters: [query('id', 'Credential family.', true)],
    data: CREDENTIAL,
    notFound: 'No such credential family',
  },
  { path: '/x/stats/fields', operationId: 'xStatsFields', summary: 'Which fields are asked for, and how many', parameters: [FAMILY], data: FIELDS },
  {
    path: '/x/stats/field',
    operationId: 'xStatsField',
    summary: 'One field',
    parameters: [query('key', 'Field key, `<family>|<path>`.', true)],
    data: FIELD,
    notFound: 'No intended use asks for the field',
  },
  { path: '/x/stats/combinations', operationId: 'xStatsCombinations', summary: 'What is asked for together in one intended use', parameters: [FAMILY], data: COMBINATIONS },
  { path: '/x/stats/ecosystem', operationId: 'xStatsEcosystem', summary: 'Supply and demand, supervisory authorities, certificates', data: ECOSYSTEM },
  {
    path: '/x/uses',
    operationId: 'xUses',
    summary: 'Intended uses',
    parameters: [query('family', 'Names a credential of this family.'), query('category', 'Purpose category.'), query('field', 'Asks for this field, directly or with the whole entry that holds it.'), ...paging(50, 100)],
    data: page(ref('UseView')),
  },
  {
    path: '/x/search',
    operationId: 'xSearch',
    summary: 'Search the parties',
    description: 'Names, service descriptions, purposes in German and English, credential types and field names, with prefixes and small spelling mistakes. Best match first, or by name without a text. A filter value that nothing matches gives no results.',
    parameters: [...SEARCH_FILTERS, ...paging(50, 100)],
    data: page(ref('SearchHit')),
  },
  {
    path: '/x/search.csv',
    operationId: 'xSearchCsv',
    summary: 'Search the parties, as a table',
    description: 'All matches of /x/search, one line per matching intended use; a party without any has one line. UTF-8 with a byte order mark. A text that a spreadsheet would run as a formula begins with an apostrophe, also after a comma or semicolon within the text.',
    parameters: [...SEARCH_FILTERS, { name: 'lang', in: 'query', schema: { type: 'string', enum: ['en', 'de'], default: 'en' }, description: 'Language of the names; in German the separator is a semicolon.' }],
    data: str,
    file: { type: 'text/csv', description: 'The table' },
  },
  { path: '/x/search/options', operationId: 'xSearchOptions', summary: 'The values the search filters can take', data: SEARCH_OPTIONS },
  {
    path: '/x/parties/{id}',
    operationId: 'xParty',
    summary: 'One party that is registered now',
    parameters: [{ name: 'id', in: 'path', required: true, schema: str, description: 'Identifier of the party in the source API (`x_source.id` of a WRP).' }],
    data: PARTY,
    notFound: 'Not registered now',
  },
  {
    path: '/x/changes',
    operationId: 'xChanges',
    summary: 'History of the register',
    description: 'Dates the register gives (registrations, revocations, also announced ones) and changes found by comparing register states. What is removed from the register keeps its history.',
    parameters: [
      query('topic', 'certificate, removed, use, attestation, party, or request with `extended`.'),
      query('kind', 'Kind of event.'),
      query('month', 'YYYY-MM.'),
      query('party', 'Identifier of a party in the source API, also of one that is no longer registered.'),
      EXTENDED,
      ...paging(300, 500),
    ],
    data: CHANGES,
  },
  { path: '/x/quality', operationId: 'xQuality', summary: 'What had to be repaired, and entries that look incomplete', data: QUALITY },
  { path: '/x/quality/findings', operationId: 'xQualityFindings', summary: 'Findings of one data quality rule', parameters: [query('rule', 'Data quality rule; without it, the findings of all rules.'), ...paging(100, 500)], data: page(ref('Finding')) },
];

/** Adds the analysis resources to the instance document. */
export function addAnalysis(doc: Record<string, any>): void {
  for (const [name, schema] of Object.entries(SCHEMAS)) doc.components.schemas[`XAnalysis${name}`] = schema;
  for (const r of RESOURCES) {
    doc.paths[r.path] = {
      get: {
        tags: ['Analysis (not part of EN 319 486)'],
        operationId: r.operationId,
        summary: r.summary,
        description: [NOT_EN, r.description, OWN_READING].filter(Boolean).join(' '),
        parameters: r.parameters ?? [],
        responses: {
          '200': { description: 'The analysis of the latest register state', content: r.file ? { [r.file.type]: { schema: { type: 'string', description: r.file.description } } } : { 'application/json': { schema: obj({ meta: ref('Meta'), data: r.data }) } } },
          '304': { description: 'Unchanged since the ETag given in If-None-Match' },
          '400': { description: 'A parameter is malformed, or a register state is asked for (`as_of_sequence`, `evaluated_at`)' },
          ...(r.notFound ? { '404': { description: r.notFound } } : {}),
          '503': { description: 'The register has not been read yet' },
        },
      },
    };
  }
}

/** The URLs for x_extensions of the discovery document, as templates where parameters are required. */
export const analysisUrls = (base: string): Record<string, string> => ({
  vocabulary_uri: `${base}/x/vocabulary`,
  stats_overview_uri: `${base}/x/stats/overview`,
  stats_credentials_uri: `${base}/x/stats/credentials`,
  stats_credential_uri: `${base}/x/stats/credential?id={family}`,
  stats_fields_uri: `${base}/x/stats/fields`,
  stats_field_uri: `${base}/x/stats/field?key={key}`,
  stats_combinations_uri: `${base}/x/stats/combinations`,
  stats_ecosystem_uri: `${base}/x/stats/ecosystem`,
  uses_uri: `${base}/x/uses`,
  search_uri: `${base}/x/search`,
  search_csv_uri: `${base}/x/search.csv`,
  search_options_uri: `${base}/x/search/options`,
  party_uri: `${base}/x/parties/{id}`,
  changes_uri: `${base}/x/changes`,
  quality_uri: `${base}/x/quality`,
  quality_findings_uri: `${base}/x/quality/findings`,
});

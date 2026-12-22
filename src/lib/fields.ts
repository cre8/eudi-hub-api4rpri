/**
 * What a requested field means for the reader: which sub-fields a whole-object request
 * covers, how many fields a request counts as, and a plain name for each field.
 * Keys are `<family>|<path>`, as in the normalised register.
 */

/**
 * Object fields and the sub-fields they hold. Asking for the object asks for all of them,
 * so `address` counts as each of its parts and not as one field.
 * The parts are those of the German PID; edit when a credential gains object fields.
 */
export const CLAIM_PARENTS: Record<string, Record<string, string[]>> = {
  pid: {
    address: ['street_address', 'locality', 'postal_code', 'country'],
    place_of_birth: ['locality'],
  },
};

const familyOfKey = (key: string) => key.slice(0, key.indexOf('|'));
const pathOfKey = (key: string) => key.slice(key.indexOf('|') + 1);

/** The sub-field keys a whole-object key stands for, or undefined for an ordinary field. */
export function childrenOf(key: string): string[] | undefined {
  const family = familyOfKey(key);
  const path = pathOfKey(key);
  return CLAIM_PARENTS[family]?.[path]?.map((c) => `${family}|${path}/${c}`);
}

/** The fields a request reaches: whole objects are replaced by their sub-fields. */
export function expandClaims(keys: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const key of keys) {
    const children = childrenOf(key);
    if (children) for (const c of children) out.add(c);
    else out.add(key);
  }
  return out;
}

const AGE_CHECK = /\|age_equal_or_over\/\d+$/;

/** True for an "aged NN or over" answer, which reveals a yes or no and not the birth date. */
export const isAgeCheck = (key: string) => AGE_CHECK.test(key);

/**
 * How many fields a request counts as. Several age thresholds of one credential count once:
 * they are one kind of answer, and six thresholds are not six times the data of one.
 */
export function fieldCount(expanded: Iterable<string>): number {
  let n = 0;
  const ageFamilies = new Set<string>();
  for (const key of expanded) {
    if (isAgeCheck(key)) ageFamilies.add(familyOfKey(key));
    else n++;
  }
  return n + ageFamilies.size;
}

/** Plain names by path, English and German. The same path means the same in every credential here. */
const LABELS: Record<string, [string, string]> = {
  family_name: ['Family name', 'Familienname'],
  given_name: ['Given name', 'Vorname'],
  name: ['Name', 'Name'],
  surname: ['Surname', 'Nachname'],
  birthdate: ['Date of birth', 'Geburtsdatum'],
  birth_date: ['Date of birth', 'Geburtsdatum'],
  raw_eid_birth_date: ['Date of birth as on the ID card', 'Geburtsdatum wie auf dem Ausweis'],
  age_birth_year: ['Year of birth', 'Geburtsjahr'],
  birth_family_name: ['Family name at birth', 'Geburtsname'],
  birth_given_name: ['Given name at birth', 'Vorname bei Geburt'],
  also_known_as: ['Also known as', 'Auch bekannt als'],
  artistic_name: ['Artistic name', 'Künstlername'],
  academic_title: ['Academic title', 'Akademischer Titel'],
  title: ['Title', 'Titel'],
  nationalities: ['Nationality', 'Staatsangehörigkeit'],
  place_of_birth: ['Place of birth (whole entry)', 'Geburtsort (ganzer Eintrag)'],
  'place_of_birth/locality': ['Place of birth', 'Geburtsort'],
  'place_of_birth/no_place_info': ['Place of birth: no information', 'Geburtsort: keine Angabe'],
  birth_place: ['Place of birth', 'Geburtsort'],
  address: ['Address (whole entry)', 'Anschrift (ganzer Eintrag)'],
  'address/street_address': ['Street and house number', 'Straße und Hausnummer'],
  'address/house_number': ['House number', 'Hausnummer'],
  'address/locality': ['Town of residence', 'Wohnort'],
  'address/postal_code': ['Postal code', 'Postleitzahl'],
  'address/region': ['Region of residence', 'Region des Wohnsitzes'],
  'address/country': ['Country of residence', 'Wohnsitzland'],
  'address/formatted': ['Address as one text', 'Anschrift als Text'],
  picture: ['Photo', 'Lichtbild'],
  personal_administrative_number: ['Administrative number', 'Verwaltungsnummer'],
  document_number: ['Document number', 'Dokumentennummer'],
  document_type: ['Document type', 'Dokumentenart'],
  source_document_type: ['Type of ID document', 'Art des Ausweisdokuments'],
  issuing_authority: ['Issuing authority', 'Ausstellende Behörde'],
  issuing_country: ['Issuing country', 'Ausstellender Staat'],
  issuing_jurisdiction: ['Issuing region', 'Ausstellende Region'],
  date_of_expiry: ['Expiry date', 'Ablaufdatum'],
  expiry_date: ['Expiry date', 'Ablaufdatum'],
  date_of_issuance: ['Date of issue', 'Ausstellungsdatum'],
  issue_date: ['Date of issue', 'Ausstellungsdatum'],
  'cnf/jwk': ['Key of the wallet (technical)', 'Schlüssel der Wallet (technisch)'],
  driving_privileges: ['Driving entitlements', 'Fahrerlaubnisklassen'],
  un_distinguishing_sign: ['Country sign of the licence', 'Nationalitätszeichen'],
  'company_info/name': ['Company name', 'Name des Unternehmens'],
  departments: ['Departments', 'Abteilungen'],
  department_codes: ['Department codes', 'Abteilungskürzel'],
  roles: ['Roles', 'Rollen'],
  role_codes: ['Role codes', 'Rollenkürzel'],
  email_address: ['Email address', 'E-Mail-Adresse'],
  employee_id: ['Employee number', 'Personalnummer'],
  sub: ['Identifier of the person', 'Kennung der Person'],
  member_id: ['Membership number', 'Mitgliedsnummer'],
  membership_tier: ['Membership level', 'Mitgliedsstufe'],
  library_identifier: ['Library ID', 'Bibliothekskennung'],
};

/** A plain name for the field; a field without one keeps its registered path. */
export function fieldLabel(key: string, lang: 'en' | 'de'): string {
  const path = pathOfKey(key);
  const age = /^age_equal_or_over\/(\d+)$/.exec(path);
  if (age) return lang === 'de' ? `Mindestens ${age[1]} Jahre alt` : `Aged ${age[1]} or over`;
  const label = LABELS[path];
  return label ? label[lang === 'de' ? 1 : 0] : path;
}

/** True when the field has a plain name, so the registered path is worth showing next to it. */
export const hasFieldLabel = (key: string) => fieldLabel(key, 'en') !== pathOfKey(key);

export const FIELD_GROUPS = ['name', 'birth', 'age', 'address', 'document', 'other'] as const;
export type FieldGroup = (typeof FIELD_GROUPS)[number];

/** A coarse topic, used to keep related fields next to each other. */
export function fieldGroup(key: string): FieldGroup {
  const path = pathOfKey(key);
  if (isAgeCheck(key)) return 'age';
  if (/^(address|resident)/.test(path)) return 'address';
  if (/birth/.test(path)) return 'birth';
  if (/name|title|also_known_as/.test(path) && !/company/.test(path)) return 'name';
  if (/issu|expiry|document|cnf|administrative/.test(path)) return 'document';
  return 'other';
}

/** Orders fields by topic, keeping the given order within a topic. */
export function byGroup(keys: Iterable<string>): string[] {
  const list = [...keys];
  return list
    .map((key, i) => ({ key, i, g: FIELD_GROUPS.indexOf(fieldGroup(key)) }))
    .sort((a, b) => a.g - b.g || a.i - b.i)
    .map((x) => x.key);
}

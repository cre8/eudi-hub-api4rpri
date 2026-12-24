import type { Family } from './types';

/**
 * Credential families group the types that stand for the same kind of credential,
 * so "who asks for the PID" counts every format and spelling of it.
 * A type that is in no family becomes a family of its own.
 * Edit this list when the register gains new types.
 */
export const FAMILIES: Family[] = [
  {
    id: 'pid',
    label: 'PID',
    description: 'Person identification data from the national ID card',
    descriptionDe: 'Personenidentifizierungsdaten aus dem Personalausweis',
    types: [
      'urn:eudi:pid:de:1',
      'urn:eudi:pid:1',
      'eu.europa.ec.eudi.pid.1',
      'eu.europa.ec.eudi.pid.de.1',
    ],
  },
  {
    id: 'mdl',
    label: 'Mobile driving licence',
    labelDe: 'Mobiler Führerschein',
    description: 'ISO/IEC 18013-5 mDL',
    descriptionDe: 'ISO/IEC 18013-5 mDL',
    types: ['org.iso.18013.5.1.mDL'],
  },
  {
    id: 'employee',
    label: 'Employee ID',
    labelDe: 'Mitarbeiterausweis',
    types: [
      'eu.europa.ec.eudi:employee:1',
      'https://auth.fokus.fraunhofer.de/credentials/fokus-employee/v3',
      'https://werkzeug.dcaiti.tu-berlin.de/credentials/dcaiti-employee/v3',
    ],
  },
  {
    id: 'student-id',
    label: 'Student ID',
    labelDe: 'Studierendenausweis',
    types: [
      'https://eudi.identity.fu-berlin.de/vct/student-id/0.6.0',
      'https://eudi.identity.fu-berlin.de/issuers/fu-berlin/credentials-metadata/vct/student-id-sd-jwt',
      'https://eudi.identity.fu-berlin.de:9443/issuers/fu-berlin/credentials-metadata/vct/student-id-sd-jwt',
      'https://hs-muenchen.wallet-eudi-production.uninow.com/vct/hs-muenchen/student-id',
    ],
  },
  {
    id: 'enrolment',
    label: 'Certificate of enrolment',
    labelDe: 'Immatrikulationsbescheinigung',
    types: ['urn:eu.europa.ec.eudi:immatrikulationsbescheinigung:1.0'],
  },
  {
    id: 'ehrenamtskarte',
    label: 'Volunteer card (Ehrenamtskarte)',
    labelDe: 'Ehrenamtskarte',
    types: ['urn:de:eaa:ehrenamtskarte:1'],
  },
  {
    id: 'dresdenpass',
    label: 'Dresden-Pass',
    types: ['urn:de:dresden:eaa:dresdenpass:1'],
  },
  {
    id: 'health-card',
    label: 'Health insurance card',
    labelDe: 'Gesundheitskarte',
    description: 'Proof of health insurance: the insured person, the insurance and the cost bearer',
    descriptionDe: 'Nachweis der Krankenversicherung: versicherte Person, Versicherung und Kostenträger',
    types: ['urn:eu:europa:ec:eudi:health_card:1'],
  },
  {
    id: 'loyalty-card',
    label: 'Loyalty card',
    labelDe: 'Kundenkarte',
    types: ['urn:eudi:eaa:loyalty-card:1'],
  },
];

/** Registered types that are misspellings of another type. Quotes and whitespace are trimmed before this lookup. */
export const TYPE_ALIASES: Record<string, string> = {};

/** mdoc document types, used to spot SD-JWT requests that name a doctype as vct. */
export const MDOC_DOCTYPES = new Set(['org.iso.18013.5.1.mDL', 'eu.europa.ec.eudi.pid.1']);

/**
 * Field names that mean the same within a family, mapped to the SD-JWT name.
 * Lets "birth_date" in the mdoc PID count with "birthdate" in the SD-JWT PID.
 */
export const CLAIM_ALIASES: Record<string, Record<string, string>> = {
  pid: {
    birth_date: 'birthdate',
    birth_place: 'place_of_birth/locality',
    nationality: 'nationalities',
    family_name_birth: 'birth_family_name',
    birth_name: 'birth_family_name',
    resident_city: 'address/locality',
    resident_postal_code: 'address/postal_code',
    resident_country: 'address/country',
    resident_street: 'address/street_address',
    resident_state: 'address/region',
    resident_house_number: 'address/house_number',
    expiry_date: 'date_of_expiry',
    issue_date: 'date_of_issuance',
    issuance_date: 'date_of_issuance',
  },
  mdl: {},
};

/** Own members only: a registered name can be anything, also "constructor". */
export const lookup = <T>(map: Record<string, T>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

const AGE_OVER = /^age_over_(\d+)$/;

export function canonicalClaimPath(family: string, path: string): string {
  const age = AGE_OVER.exec(path);
  if (family === 'pid' && age) return `age_equal_or_over/${age[1]}`;
  return lookup(lookup(CLAIM_ALIASES, family) ?? {}, path) ?? path;
}

const typeToFamily = new Map<string, string>();
for (const f of FAMILIES) for (const t of f.types) typeToFamily.set(t, f.id);

export function cleanType(raw: string): string {
  const trimmed = raw.trim().replace(/^["']+|["']+$/g, '').trim();
  return lookup(TYPE_ALIASES, trimmed) ?? trimmed;
}

export function familyOf(type: string): string {
  return typeToFamily.get(type) ?? `type:${type}`;
}

/** A label for a type that has no family: the last meaningful part of a URL or URN. */
export function shortType(type: string): string {
  const parts = type.split(/[/:]/).filter(Boolean);
  return parts.slice(-2).join(' ') || type;
}

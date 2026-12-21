/**
 * Purpose categories, found by keywords in the German and English purpose texts.
 * A purpose can fall into several categories. The rules are deliberately simple and
 * the viewer says so: they sort, they do not judge.
 */
export interface Category {
  id: string;
  label: string;
  labelDe: string;
  pattern: RegExp;
}

export const CATEGORIES: Category[] = [
  {
    id: 'aml',
    label: 'Anti-money-laundering / KYC',
    labelDe: 'Geldwäscheprävention / KYC',
    pattern: /geldwäsche|money laundering|\baml\b|\bkyc\b|\bgwg\b|know your customer|sanktions?liste|sanctions? list/i,
  },
  {
    id: 'identity',
    label: 'Identity verification',
    labelDe: 'Identitätsprüfung',
    pattern: /identi|ausweis|verify (?:your|the) (?:identity|person)/i,
  },
  {
    id: 'age',
    label: 'Age verification',
    labelDe: 'Altersprüfung',
    pattern: /\bage\b|\balter\b|altersnachweis|volljährig|majority|at least 1[2-8]|mindestens 1[2-8]|über 1[68]/i,
  },
  {
    id: 'account',
    label: 'Account sign-up or login',
    labelDe: 'Registrierung oder Anmeldung',
    pattern: /account|\bkonto|login|log in|anmeld|registrier|registration|onboarding|bundid|sign[- ]?up/i,
  },
  {
    id: 'driving',
    label: 'Driving licence',
    labelDe: 'Führerschein',
    pattern: /driv|führerschein|fahrerlaubnis/i,
  },
  {
    id: 'signature',
    label: 'Signing documents',
    labelDe: 'Dokumente unterschreiben',
    pattern: /signatur|signature|\bsign(?:ing|ed)?\b(?![- ]?up)|unterschr|unterzeichn/i,
  },
  {
    id: 'issuance',
    label: 'Issuing a credential',
    labelDe: 'Ausstellung eines Nachweises',
    pattern: /issu(?:e|ing|ance)\b.*credential|credential.*issu|ausstell/i,
  },
  {
    id: 'address',
    label: 'Address or residence',
    labelDe: 'Adresse oder Wohnsitz',
    pattern: /\baddress|adresse|wohnort|wohnsitz|reside|\blive in\b|umzug|\bmove\b/i,
  },
  {
    id: 'membership',
    label: 'Student, employee or member status',
    labelDe: 'Studierenden-, Beschäftigten- oder Mitgliedsstatus',
    pattern: /student|studier|employee|mitarbeit|library|bibliothek|member|mitglied/i,
  },
];

export const OTHER_CATEGORY: Category = { id: 'other', label: 'Other', labelDe: 'Sonstiges', pattern: /$^/ };

export function categorize(texts: (string | undefined)[]): string[] {
  const text = texts.filter(Boolean).join('\n');
  const hits = CATEGORIES.filter((c) => c.pattern.test(text)).map((c) => c.id);
  return hits.length > 0 ? hits : [OTHER_CATEGORY.id];
}

export function categoryLabel(id: string, lang: 'en' | 'de' = 'en'): string {
  const c = CATEGORIES.find((x) => x.id === id) ?? OTHER_CATEGORY;
  return lang === 'de' ? c.labelDe : c.label;
}

import type { Analytics } from './analytics';
import { rolesOf } from './analytics';
import { CATEGORIES, OTHER_CATEGORY } from './categories';
import { fieldLabel } from './fields';
import type { Match } from './search';

type Lang = 'en' | 'de';

/**
 * One cell. Spreadsheets run a text that begins like a formula, and most texts here are written
 * by the registered parties, so such a text gets an apostrophe in front. A program can also split
 * at another separator than the one of the file: hence the same within a text, and quotes for all of them.
 */
function cell(value: string): string {
  const safe = value.replace(/\r\n?/g, '\n').replace(/(^|[,;\t\n])(?=[\s\p{Cf}]*[=+\-@|%\uFF1D\uFF0B\uFF0D\uFF20])/gu, "$1'");
  return /[",;\t\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const HEAD: Record<Lang, string[]> = {
  en: [
    'Organisation', 'Legal names', 'Identifier', 'Country', 'Sector', 'Role', 'Status', 'Data protection authority', 'Credentials issued',
    'Purpose (English)', 'Purpose (German)', 'Purpose categories', 'Credentials requested', 'Types requested', 'Fields requested', 'Registered names of the fields',
    'Status of the use', 'Use registered', 'Privacy policy', 'Register ID', 'ID of the use',
  ],
  de: [
    'Organisation', 'Rechtliche Namen', 'Kennung', 'Land', 'Sektor', 'Rolle', 'Status', 'Datenschutzaufsicht', 'Ausgestellte Nachweise',
    'Zweck (Englisch)', 'Zweck (Deutsch)', 'Zweckgruppen', 'Angefragte Nachweise', 'Angefragte Typen', 'Angefragte Felder', 'Registrierte Namen der Felder',
    'Status der Verwendung', 'Verwendung registriert', 'Datenschutzerklärung', 'Register-ID', 'ID der Verwendung',
  ],
};

const ROLES = {
  en: { verifier: 'requests', issuer: 'issues', both: 'requests and issues', none: 'nothing declared' },
  de: { verifier: 'fragt an', issuer: 'stellt aus', both: 'fragt an und stellt aus', none: 'nichts angegeben' },
};
const SECTORS = { en: ['public', 'private'], de: ['öffentlich', 'privat'] };

/**
 * The matches as a table, one line per intended use; a party without any has one line of its own.
 * With a byte order mark, and semicolons in German: as Excel expects it.
 */
export function csv(a: Analytics, matches: Match[], lang: Lang): string {
  const separator = lang === 'de' ? ';' : ',';
  const categories = new Map([...CATEGORIES, OTHER_CATEGORY].map((c) => [c.id, lang === 'de' ? c.labelDe : c.label]));
  const unique = (values: string[]) => [...new Set(values)].join(', ');
  const rows = matches.flatMap(({ rp, uses }) => {
    const party = [
      rp.name,
      rp.legalNames.join(', '),
      rp.wrpId,
      rp.country,
      SECTORS[lang][rp.isPublic ? 0 : 1]!,
      ROLES[lang][rolesOf(rp)],
      rp.status,
      rp.authority?.name ?? '',
      unique(rp.provides.map((p) => a.familyLabel(p.family, lang))),
    ];
    if (!uses.length) return [[...party, ...Array<string>(10).fill(''), rp.id, '']];
    return uses.map((u) => {
      // With several credentials, the fields say which one they are of.
      const of = (family: string, fields: string) => (u.credentials.length > 1 ? `${a.familyLabel(family, lang)}: ${fields}` : fields);
      return [
        ...party,
        u.purpose.en ?? '',
        u.purpose.de ?? '',
        u.categories.map((c) => categories.get(c) ?? c).join(', '),
        unique(u.credentials.map((c) => a.familyLabel(c.family, lang))),
        unique(u.credentials.map((c) => c.type)),
        u.credentials.map((c) => of(c.family, c.claims.map((cl) => fieldLabel(cl.key, lang)).join(', '))).join('; '),
        u.credentials.map((c) => of(c.family, c.claims.map((cl) => cl.path).join(', '))).join('; '),
        u.status,
        u.createdAt.slice(0, 10),
        u.privacyPolicy ?? '',
        rp.id,
        u.id,
      ];
    });
  });
  return `\uFEFF${[HEAD[lang], ...rows].map((r) => r.map(cell).join(separator)).join('\r\n')}\r\n`;
}

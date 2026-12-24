import { canonicalClaimPath, cleanType, familyOf } from './aliases';
import { categorize } from './categories';
import type { Text } from './contract';
import type {
  Certificate,
  Claim,
  RawCertificate,
  RawCredentialMeta,
  RawRelyingParty,
  RawText,
  RelyingParty,
  RequestedCredential,
} from './types';

const ENTITLEMENT_PREFIX = 'https://uri.etsi.org/19475/Entitlement/';

function text(values: RawText[] | undefined): Text {
  const out: Text = {};
  for (const v of values ?? []) {
    const lang = String(v.lang).toLowerCase().slice(0, 2);
    if ((lang === 'en' || lang === 'de') && !out[lang]) out[lang] = String(v.value ?? '').trim();
  }
  return out;
}

function rawTypeOf(format: string, meta: RawCredentialMeta | undefined): string {
  if (format === 'mso_mdoc') return String(meta?.doctypeValue ?? '');
  return String(meta?.vctValues?.[0] ?? meta?.doctypeValue ?? '');
}

const NEEDS_REPAIR = /[\s"'.]/;

/** PID fields that only ever start a path: one of them in the middle of a path starts a new field. */
const PID_TOP_LEVEL = new Set([
  'family_name',
  'given_name',
  'birthdate',
  'birth_date',
  'birth_name',
  'birth_family_name',
  'birth_given_name',
  'nationalities',
  'nationality',
  'address',
  'place_of_birth',
  'issuing_country',
  'issuing_authority',
  'date_of_expiry',
  'date_of_issuance',
  'source_document_type',
  'academic_title',
  'title',
  'age_equal_or_over',
]);

function splitAtTopLevel(family: string, path: string): string[] {
  if (family !== 'pid') return [path];
  const out: string[][] = [];
  for (const segment of path.split('/')) {
    const current = out.at(-1);
    if (!current || PID_TOP_LEVEL.has(segment)) out.push([segment]);
    else current.push(segment);
  }
  return out.map((s) => s.join('/'));
}

/**
 * Reads one registered claim path. mdoc paths start with the namespace, which is dropped
 * so the field name can be compared across formats. Paths with several names pasted into
 * one segment or one path, dot notation or quotes are repaired and marked as such.
 */
export function parseClaim(format: string, family: string, rawPath: unknown[]): Claim[] {
  const raw = rawPath.map((p) => String(p));
  const segments = format === 'mso_mdoc' && raw.length > 1 ? raw.slice(1) : raw;
  const needsRepair = segments.some((s) => NEEDS_REPAIR.test(s) || s.includes('/'));
  const candidates = (
    needsRepair
      ? segments
          .join('/')
          .split(/\s+/)
          .map((t) => t.replace(/["']/g, '').replace(/\./g, '/').replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, ''))
          .filter(Boolean)
      : [segments.join('/')]
  ).flatMap((c) => splitAtTopLevel(family, c));
  const repaired = needsRepair || candidates.length > 1;
  return candidates.map((candidate) => {
    const path = canonicalClaimPath(family, candidate);
    return { raw, path, key: `${family}|${path}`, repaired };
  });
}

function dedupe(claims: Claim[]): Claim[] {
  const seen = new Set<string>();
  return claims.filter((c) => (seen.has(c.key) ? false : (seen.add(c.key), true)));
}

function httpOnly(uris: (string | undefined | null)[] | undefined): string[] {
  return (uris ?? []).filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u.trim()));
}

export function normalizeCertificate(c: RawCertificate): Certificate {
  return {
    kind: c.certificateType ?? 'unknown',
    status: c.status,
    validFrom: c.validFrom,
    validUntil: c.validUntil,
    revokedAt: c.revokedAt ?? null,
    reason: c.revocationReason ?? null,
    intendedUseId: c.intendedUseId ?? null,
  };
}

export function normalizeRelyingParty(r: RawRelyingParty): Omit<RelyingParty, 'wrpId'> {
  const uses = (r.intendedUses ?? []).map((u) => {
    const purpose = text(u.purpose);
    const credentials: RequestedCredential[] = (u.requestedCredentials ?? []).map((c) => {
      const rawType = rawTypeOf(c.format, c.meta);
      const type = cleanType(rawType);
      const family = familyOf(type);
      const claims = dedupe(
        (c.claims ?? []).flatMap((cl) => (Array.isArray(cl.path) ? parseClaim(c.format, family, cl.path) : [])),
      );
      return { format: c.format, rawType, type, family, claims };
    });
    return {
      id: u.intendedUseId,
      status: u.status,
      createdAt: u.createdAt,
      revokedAt: u.revocationDate ?? null,
      purpose,
      privacyPolicy: httpOnly([u.privacyPolicy])[0] ?? null,
      categories: categorize([purpose.en, purpose.de]),
      credentials,
    };
  });
  const provides = (r.providedAttestations ?? []).map((a) => {
    const rawType = rawTypeOf(a.format, a.meta);
    const type = cleanType(rawType);
    return { id: a.id, createdAt: a.createdAt, format: a.format, rawType, type, family: familyOf(type) };
  });
  const sa = r.supervisoryAuthority;
  return {
    id: r.id,
    name: r.displayName.trim(),
    legalNames: r.legalNames ?? [],
    country: r.country ?? '',
    isPublic: r.isPublicSectorBody === true,
    entitlements: (r.entitlements ?? []).map((e) => e.replace(ENTITLEMENT_PREFIX, '')),
    status: r.status,
    description: text(r.serviceDescriptions),
    infoUris: httpOnly(r.infoUris),
    supportUris: httpOnly(r.contact?.supportUris),
    emails: r.contact?.emails ?? [],
    phones: r.contact?.phones ?? [],
    authority: sa?.legalNames?.[0]
      ? {
          name: sa.legalNames[0].trim(),
          uri: httpOnly([sa.uri])[0] ?? null,
          email: sa.email ?? null,
          phone: sa.phone ?? null,
        }
      : null,
    provides,
    uses,
    certificates: (r.certificates ?? []).map(normalizeCertificate),
    roles: { issuer: provides.length > 0, verifier: uses.length > 0 },
  };
}

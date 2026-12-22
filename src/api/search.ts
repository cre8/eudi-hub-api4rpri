import { ApiError } from '../common/api-error';
import { Credential, IntendedUse, WalletRelyingParty, WalletRelyingPartyService } from '../common/types';
import { partialMatch } from '../common/util';
import { Query } from './query';

/* ---------- shared matching ---------- */

export interface CredentialFilter {
  credentialMeta?: string;
  credentialFormat?: string;
  claimPath?: string;
}

function hasCredentialFilter(f: CredentialFilter): boolean {
  return f.credentialMeta !== undefined || f.credentialFormat !== undefined || f.claimPath !== undefined;
}

/** credentialMeta, credentialFormat and claimPath match within one credential (API-5.4.2-08). */
function credentialMatches(c: Credential, f: CredentialFilter): boolean {
  if (f.credentialFormat !== undefined && c.format !== f.credentialFormat) return false;
  if (f.credentialMeta !== undefined && !(c.meta.vct_values ?? []).includes(f.credentialMeta) && c.meta.doctype_value !== f.credentialMeta) return false;
  if (f.claimPath !== undefined && !c.claims.some((cl) => cl.normalizedPath === f.claimPath)) return false;
  return true;
}

function identifierMatches(w: WalletRelyingParty, id: string): boolean {
  return w.wrpId === id || w.identifier.some((i) => i.identifier === id);
}

/** Intended uses of a WRP that belong to the given services. */
function usesOfServices(w: WalletRelyingParty, services: WalletRelyingPartyService[]): IntendedUse[] {
  const ids = new Set(services.flatMap((s) => s.intendedUseIds));
  return w.intendedUses.filter((u) => ids.has(u.intendedUseIdentifier));
}

/* ---------- /wrp (Table 5) ---------- */

export const WRP_FILTERS = [
  'legalName', 'tradeName', 'identifier', 'serviceIdentifier', 'identifierType', 'policy', 'entitlement',
  'providedAttestation', 'credentialMeta', 'credentialFormat', 'claimPath', 'intendedUseIdentifier',
  'usesIntermediary', 'isIntermediary', 'q', 'country', 'status', 'changedAfterSequence',
] as const;

export interface WrpFilter extends CredentialFilter {
  legalName?: string;
  tradeName?: string;
  identifier?: string;
  serviceIdentifier?: string;
  identifierType?: string;
  policy?: string;
  entitlement?: string;
  providedAttestation?: string;
  intendedUseIdentifier?: string;
  usesIntermediary?: string;
  isIntermediary?: boolean;
  q?: string;
  country?: string;
  status?: string;
  changedAfterSequence?: bigint;
}

export function parseWrpFilter(q: Query): WrpFilter {
  return {
    legalName: q.partial('legalName'),
    tradeName: q.partial('tradeName'),
    identifier: q.exact('identifier'),
    serviceIdentifier: q.exact('serviceIdentifier'),
    identifierType: q.exact('identifierType'),
    policy: q.exact('policy'),
    entitlement: q.exact('entitlement'),
    providedAttestation: q.exact('providedAttestation'),
    credentialMeta: q.exact('credentialMeta'),
    credentialFormat: q.exact('credentialFormat'),
    claimPath: q.exact('claimPath'),
    intendedUseIdentifier: q.exact('intendedUseIdentifier'),
    usesIntermediary: q.exact('usesIntermediary'),
    isIntermediary: q.bool('isIntermediary'),
    q: q.partial('q'),
    country: q.exact('country'),
    status: q.oneOf('status', ['active', 'suspended', 'cancelled', 'historic'] as const),
    changedAfterSequence: q.seq('changedAfterSequence'),
  };
}

/**
 * Applies the filters of Table 5 to one WRP. Returns the WRP to publish
 * (reduced to the matching services, API-5.4.1-09) or undefined.
 * Filters on services, intended uses and credentials match within one group
 * (API-5.4.1-04): one service, one of its intended uses, one credential.
 */
export function matchWrp(w: WalletRelyingParty, f: WrpFilter): WalletRelyingParty | undefined {
  const ci = (a?: string, b?: string) => a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();

  if (f.legalName !== undefined && !(w.legalPerson?.legalName ?? []).some((n) => partialMatch(n, f.legalName!))
      && !partialMatch(w.naturalPerson?.givenName, f.legalName) && !partialMatch(w.naturalPerson?.familyName, f.legalName)) return undefined;
  if (f.identifier !== undefined && !identifierMatches(w, f.identifier)) return undefined;
  if (f.identifierType !== undefined && !w.identifier.some((i) => ci(i.typeCode, f.identifierType) || ci(i.type, f.identifierType))) return undefined;
  if (f.country !== undefined && !ci(w.country, f.country)) return undefined;
  if (f.status !== undefined && w.status !== f.status) return undefined;
  if (f.changedAfterSequence !== undefined && !(BigInt(w.lastSequenceNumber) > f.changedAfterSequence)) return undefined;
  if (f.isIntermediary !== undefined && w.isIntermediary !== f.isIntermediary
      && !(f.isIntermediary && w.services.some((s) => s.isIntermediary))) return undefined;
  if (f.usesIntermediary !== undefined) {
    if (f.usesIntermediary === 'true' || f.usesIntermediary === 'false') {
      if ((w.usesIntermediaries.length > 0) !== (f.usesIntermediary === 'true')) return undefined;
    } else if (!w.usesIntermediaries.some((r) => r.identifier === f.usesIntermediary)
        && !w.services.some((s) => (s.usesIntermediaries ?? []).some((r) => r.serviceIdentifier === f.usesIntermediary))) {
      return undefined;
    }
  }
  if (f.q !== undefined) {
    const fields = [
      w.wrpId, ...(w.legalPerson?.legalName ?? []), w.naturalPerson?.givenName, w.naturalPerson?.familyName, w.tradeName,
      ...w.services.map((s) => s.serviceTradeName),
      ...w.identifier.flatMap((i) => [i.identifier, i.semanticIdentifier]),
      ...w.services.flatMap((s) => (s.usesIntermediaries ?? []).flatMap((r) => [r.identifier, r.name])),
    ];
    if (!fields.some((x) => partialMatch(x, f.q!))) return undefined;
  }

  // Service group
  let services = w.services;
  if (f.serviceIdentifier !== undefined) services = services.filter((s) => s.serviceIdentifier === f.serviceIdentifier);
  const scoped = f.serviceIdentifier !== undefined;
  if (scoped && services.length === 0) return undefined;

  if (f.tradeName !== undefined) {
    const own = !scoped && partialMatch(w.tradeName, f.tradeName);
    const svc = services.filter((s) => partialMatch(s.serviceTradeName, f.tradeName!));
    if (!own && svc.length === 0) return undefined;
    if (!own) services = svc;
  }
  if (f.providedAttestation !== undefined) {
    services = services.filter((s) => s.providesAttestations.some((p) => p.type === f.providedAttestation));
    if (services.length === 0) return undefined;
  }
  if (f.entitlement !== undefined) {
    const own = !scoped && (w.entitlements.includes(f.entitlement) || w.subEntitlements.includes(f.entitlement));
    const svc = services.filter((s) => (s.entitlements ?? []).includes(f.entitlement!) || (s.subEntitlements ?? []).includes(f.entitlement!));
    if (!own && svc.length === 0) return undefined;
    if (!own) services = svc;
  }

  // Intended-use group
  const restricted = services !== w.services;
  let uses = restricted ? usesOfServices(w, services) : w.intendedUses;
  if (f.intendedUseIdentifier !== undefined) uses = uses.filter((u) => u.intendedUseIdentifier === f.intendedUseIdentifier);
  if (hasCredentialFilter(f)) uses = uses.filter((u) => u.credentials.some((c) => credentialMatches(c, f)));
  const iuFiltered = f.intendedUseIdentifier !== undefined || hasCredentialFilter(f);
  if (iuFiltered && uses.length === 0) return undefined;

  if (f.policy !== undefined) {
    const own = !scoped && (w.policy ?? []).some((p) => p.policyURI === f.policy);
    const issuer = services.some((s) => (s.issuerPolicies ?? []).some((p) => p.policyURI === f.policy));
    const privacy = uses.some((u) => u.privacyPolicy.some((p) => p.policyURI === f.policy));
    if (!own && !issuer && !privacy) return undefined;
  }

  if (!scoped) return w;
  // API-5.4.1-09: services and intendedUses reduced to the selected services.
  return { ...w, services, intendedUses: usesOfServices(w, services) };
}

/* ---------- /intended-uses (Table 6) ---------- */

export const IU_FILTERS = [
  'identifier', 'serviceIdentifier', 'purpose', 'credentialMeta', 'credentialFormat', 'claimPath', 'policy', 'status', 'intendedUseIdentifier',
] as const;

export interface IuFilter extends CredentialFilter {
  identifier?: string;
  serviceIdentifier?: string;
  purpose?: string;
  policy?: string;
  status?: string;
  intendedUseIdentifier?: string;
}

export function parseIuFilter(q: Query, withStatusAndPurpose = true): IuFilter {
  return {
    identifier: q.exact('identifier'),
    serviceIdentifier: q.exact('serviceIdentifier'),
    purpose: withStatusAndPurpose ? q.partial('purpose') : undefined,
    credentialMeta: q.exact('credentialMeta'),
    credentialFormat: q.exact('credentialFormat'),
    claimPath: q.exact('claimPath'),
    policy: q.exact('policy'),
    status: withStatusAndPurpose ? q.oneOf('status', ['active', 'historic'] as const) : undefined,
    intendedUseIdentifier: q.exact('intendedUseIdentifier'),
  };
}

export function matchingUses(w: WalletRelyingParty, f: IuFilter): IntendedUse[] {
  if (f.identifier !== undefined && !identifierMatches(w, f.identifier)) return [];
  let uses = w.intendedUses;
  if (f.serviceIdentifier !== undefined) uses = usesOfServices(w, w.services.filter((s) => s.serviceIdentifier === f.serviceIdentifier));
  return uses.filter((u) =>
    (f.intendedUseIdentifier === undefined || u.intendedUseIdentifier === f.intendedUseIdentifier) &&
    (f.status === undefined || u.status === f.status) &&
    (f.purpose === undefined || u.purpose.some((p) => partialMatch(p.content, f.purpose!))) &&
    (f.policy === undefined || u.privacyPolicy.some((p) => p.policyURI === f.policy)) &&
    (!hasCredentialFilter(f) || u.credentials.some((c) => credentialMatches(c, f))),
  );
}

/* ---------- /wrp/check-intended-use (clause 5.4.2) ---------- */

export const CHECK_PARAMS = ['identifier', 'serviceIdentifier', 'intendedUseIdentifier', 'credentialFormat', 'claimPath', 'credentialMeta', 'policy'] as const;

export function checkIntendedUse(wrps: WalletRelyingParty[], f: IuFilter): { isRegistered: boolean; details: string } {
  if (CHECK_PARAMS.every((p) => f[p] === undefined)) throw new ApiError(400, 'At least one parameter of API-5.4.2-05 is required');
  let candidates = wrps;
  if (f.identifier !== undefined) {
    candidates = wrps.filter((w) => identifierMatches(w, f.identifier!));
    if (candidates.length === 0) throw new ApiError(404, `No wallet-relying party matches identifier ${f.identifier}`);
  }
  for (const w of candidates) {
    if (w.status !== 'active') continue;
    const services = w.services.filter((s) => s.status === 'active' && (f.serviceIdentifier === undefined || s.serviceIdentifier === f.serviceIdentifier));
    const uses = matchingUses({ ...w }, { ...f, identifier: undefined, serviceIdentifier: undefined, status: 'active' })
      .filter((u) => services.some((s) => s.intendedUseIds.includes(u.intendedUseIdentifier)));
    if (uses.length > 0) {
      return { isRegistered: true, details: `Intended use ${uses[0].intendedUseIdentifier} of ${w.wrpId} is registered and has a valid registration certificate.` };
    }
  }
  return { isRegistered: false, details: 'No active intended use of an active service of an active wallet-relying party matches the request.' };
}

import {
  Certificate,
  CertificateVerification,
  Claim,
  Credential,
  IntendedUse,
  LogEvent,
  MultiLangString,
  Policy,
  RegistrationRecordEntry,
  RegistrationRecordPayload,
  WalletRelyingParty,
  WrpReference,
} from '../common/types';
import { asArray, cmpKeys, cmpUtf8, decodeJwsPayload, fingerprint, isoDate } from '../common/util';
import { ParsedCertificate, parseArtifact, typeCodeFor } from '../hub/mapping';

/** Version of the derivation rules (clause 5.7, Annex C). */
export const RULES_VERSION = 1;

export interface RegisterState {
  asOf: number;
  evaluatedAt: string;
  /** Ordered by wrpId in UTF-8 byte order (API-5.4.1-06). */
  wrps: WalletRelyingParty[];
}

interface CertInfo {
  parsed: ParsedCertificate;
  issued: LogEvent;
  revoked?: LogEvent;
}

interface WrpAcc {
  first: LogEvent;
  last: LogEvent;
  records: Array<{ e: LogEvent; payload: RegistrationRecordPayload }>;
  certs: CertInfo[];
}

function certStatus(c: CertInfo, t: number): Certificate['status'] {
  if (c.revoked) return 'revoked';
  if (t < Date.parse(c.parsed.validFrom)) return 'not_valid_yet';
  if (c.parsed.validUntil && t >= Date.parse(c.parsed.validUntil)) return 'expired';
  return 'valid';
}

function wrpLink(id: string): string {
  return `/wrp/${encodeURIComponent(id)}`;
}

export function normalizedPath(path: Array<string | number | null>): string {
  return path.map((p) => (p === null ? '*' : String(p))).join('.');
}

/** Intended-use claims of a registration certificate (EN 319 475 names). */
export function purposeOf(purpose: unknown): MultiLangString[] {
  return asArray(purpose as Array<Record<string, string>>).map((p) => ({ lang: p.lang, content: p.content ?? p.value ?? '' }));
}

function rcPrivacyPolicy(rc: Record<string, unknown>): Policy[] {
  return asArray(rc.privacy_policy as unknown[]).flatMap((p): Policy[] => {
    if (typeof p === 'string') return [{ policyURI: p }];
    if (p && typeof p === 'object') {
      const o = p as Record<string, string>;
      const uri = o.policyURI ?? o.policy_uri ?? o.uri;
      return uri ? [{ policyURI: uri, ...(o.type ? { type: o.type } : {}) }] : [];
    }
    return [];
  });
}

/** Requested credentials as in a registration certificate, or as in the hub's own list (vctValues, doctypeValue). */
export function credentialsOf(credentials: unknown): Credential[] {
  return asArray(credentials as Array<Record<string, unknown>>).map((c) => {
    const meta = (c.meta ?? {}) as Record<string, unknown>;
    const m: Credential['meta'] = {};
    const vct = meta.vct_values ?? meta.vctValues;
    const doctype = meta.doctype_value ?? meta.doctypeValue;
    if (vct) m.vct_values = asArray(vct as string[]);
    else if (doctype) m.doctype_value = String(doctype);
    const claims = asArray((c.claims ?? c.claim) as Array<Record<string, unknown>>).map((cl): Claim => {
      const path = asArray(cl.path as Array<string | number | null>);
      const claim: Claim = { path, normalizedPath: normalizedPath(path) };
      if (Array.isArray(cl.values) && cl.values.length) claim.values = cl.values as Claim['values'];
      return claim;
    });
    return { format: String(c.format), meta: m, claims };
  });
}

/**
 * The register state at (asOf, evaluatedAt): Annex C applied to the events
 * with sequence numbers 1..asOf.
 */
export type Verifier = (c: ParsedCertificate, wrpId: string) => CertificateVerification;

export function deriveRegister(events: LogEvent[], evaluatedAt: string, verify?: Verifier): RegisterState {
  const t = Date.parse(evaluatedAt);
  const acc = new Map<string, WrpAcc>();
  const certsByFp = new Map<string, CertInfo>();

  for (const e of events) {
    let a = acc.get(e.wrp_id);
    if (!a) acc.set(e.wrp_id, (a = { first: e, last: e, records: [], certs: [] }));
    a.last = e;
    if (e.event_type === 'registration_recorded' && e.registration_record) {
      a.records.push({ e, payload: decodeJwsPayload<RegistrationRecordPayload>(e.registration_record.encoded) });
    } else if (e.event_type === 'certificate_issued' && e.certificate) {
      const ci: CertInfo = { parsed: parseArtifact(e.certificate), issued: e };
      if (!certsByFp.has(ci.parsed.fingerprint)) {
        certsByFp.set(ci.parsed.fingerprint, ci);
        a.certs.push(ci); // log order = ascending issuance sequence (OVR-C.2-05)
      }
    } else if (e.event_type === 'certificate_revoked' && e.certificate_fingerprint) {
      const ci = certsByFp.get(e.certificate_fingerprint);
      if (ci && !ci.revoked) ci.revoked = e; // OVR-C.2-02
    }
  }

  const wrps: WalletRelyingParty[] = [];
  for (const [wrpId, a] of acc) {
    if (a.records.length === 0) continue; // OVR-C.3-02
    const current = a.records[a.records.length - 1];
    const r = current.payload;

    const sourceRevocations = new Map(r.x_source?.certificateRevocations?.map((x) => [x.fingerprint, x]));

    const certificates: Certificate[] = a.certs.map((c) => {
      const out: Certificate = {
        certificateType: c.parsed.certificateType,
        certificateFingerprint: c.parsed.fingerprint,
        status: certStatus(c, t),
        validFrom: c.parsed.validFrom,
        ...(c.parsed.validUntil ? { validUntil: c.parsed.validUntil } : {}),
        issuedAt: c.issued.published_at,
        issuedEventId: c.issued.event_id,
        issuedSequenceNumber: c.issued.sequence_number,
        certificate: { mediaType: c.parsed.artifact.media_type, encoded: c.parsed.artifact.encoded },
      };
      if (c.revoked) {
        out.revokedAt = c.revoked.effective_at;
        out.revokedEventId = c.revoked.event_id;
        out.revokedSequenceNumber = c.revoked.sequence_number;
        out.revocationReason = c.revoked.revocation_reason;
      }
      if (c.parsed.rc) {
        const iu = c.parsed.rc.intended_use_id;
        if (typeof iu === 'string') out.intendedUseIdentifier = iu;
        if (c.parsed.tokenId) out.tokenId = c.parsed.tokenId; // API-5.5.2-04
      }
      if (verify) out.x_verification = verify(c.parsed, wrpId);
      const src = sourceRevocations.get(c.parsed.fingerprint);
      if (src) out.x_source = { revokedAt: src.revokedAt, ...(src.reason ? { revocationReason: src.reason } : {}) };
      return out;
    });

    // C.5: intended uses from registration certificates with purpose or credentials.
    const iuMap = new Map<string, CertInfo[]>();
    for (const c of a.certs) {
      const rc = c.parsed.rc;
      if (!rc || typeof rc.intended_use_id !== 'string') continue;
      if (rc.purpose == null && rc.credentials == null) continue;
      const list = iuMap.get(rc.intended_use_id) ?? [];
      list.push(c);
      iuMap.set(rc.intended_use_id, list);
    }
    const intendedUses: IntendedUse[] = [];
    for (const [id, list] of iuMap) {
      // insertion order = order of first registration certificate (OVR-C.5-07)
      const valid = list.filter((c) => certStatus(c, t) === 'valid');
      const source = (valid.length ? valid : list)[(valid.length ? valid : list).length - 1].parsed.rc!; // OVR-C.5-03
      const first = list[0];
      const last = list[list.length - 1];
      const iu: IntendedUse = {
        intendedUseIdentifier: id,
        wrpId,
        status: valid.length ? 'active' : 'historic',
        purpose: purposeOf(source.purpose),
        privacyPolicy: rcPrivacyPolicy(source),
        credentials: credentialsOf(source.credentials),
        createdAt: isoDate(first.issued.published_at),
        firstRegisteredAt: first.issued.published_at,
        lastConfirmedAt: last.issued.published_at,
        certificateFingerprints: list.map((c) => c.parsed.fingerprint),
        currentCertificateFingerprints: valid.map((c) => c.parsed.fingerprint),
        links: { self: `/intended-uses/${encodeURIComponent(id)}`, wrp: wrpLink(wrpId) },
      };
      if (!valid.length) {
        // Date from which no registration certificate is valid.
        const ends = list.map((c) => {
          const until = c.parsed.validUntil ? Date.parse(c.parsed.validUntil) : Infinity;
          const rev = c.revoked ? Date.parse(c.revoked.effective_at ?? c.revoked.published_at) : Infinity;
          return Math.min(until, rev);
        });
        const end = Math.max(...ends.filter((x) => Number.isFinite(x) && x <= t));
        if (Number.isFinite(end)) iu.revokedAt = isoDate(end);
      }
      const src = r.x_source?.intendedUses.find((u) => u.intendedUseId === id);
      if (src) {
        iu.x_source = {
          status: src.status,
          ...(src.createdAt ? { createdAt: src.createdAt } : {}),
          ...(src.revocationDate ? { revocationDate: src.revocationDate } : {}),
        };
      }
      intendedUses.push(iu);
    }

    const registrationRecords: RegistrationRecordEntry[] = a.records.map(({ e, payload }) => ({
      recordFingerprint: fingerprint(Buffer.from(e.registration_record!.encoded, 'utf8')),
      registrationStatus: payload.registration_status,
      recordedAt: e.published_at,
      eventId: e.event_id,
      sequenceNumber: e.sequence_number,
      record: { mediaType: 'application/jwt', encoded: e.registration_record!.encoded },
    }));

    // Cancellation date: the first record of the trailing run of cancelled records.
    let cancelledAt: string | undefined;
    for (let i = a.records.length - 1; i >= 0 && a.records[i].payload.registration_status === 'cancelled'; i--) {
      cancelledAt = a.records[i].e.published_at;
    }

    const wrp: WalletRelyingParty = {
      wrpId,
      ...(r.tradeName ? { tradeName: r.tradeName } : {}),
      ...(r.legalPerson ? { legalPerson: r.legalPerson } : {}),
      ...(r.naturalPerson ? { naturalPerson: r.naturalPerson } : {}),
      country: r.country,
      identifier: r.identifier.map((i) => ({
        identifier: i.identifier ?? i.semanticIdentifier,
        ...(i.type ? { type: i.type } : {}),
        ...(i.country ? { country: i.country } : {}),
        typeCode: typeCodeFor(i.type),
        semanticIdentifier: i.semanticIdentifier,
        ...(i.officialRecord ? { officialRecord: i.officialRecord } : {}),
      })),
      infoURI: r.infoURI ?? [],
      supportURI: r.supportURI ?? [],
      email: r.email ?? [],
      phone: r.phone ?? [],
      services: r.services ?? [],
      entitlements: r.entitlements ?? [],
      subEntitlements: r.subEntitlements ?? [],
      isPSB: r.isPSB,
      usesIntermediaries: [...(r.usesIntermediaries ?? [])].sort((x, y) => cmpUtf8(x.identifier, y.identifier)),
      actsFor: [...(r.actsFor ?? [])],
      isIntermediary: !!r.isIntermediary,
      ...(r.supervisoryAuthority ? { supervisoryAuthority: r.supervisoryAuthority } : {}),
      ...(r.policy?.length ? { policy: r.policy } : {}),
      registryURI: r.registryURI,
      createdAt: isoDate(a.first.published_at),
      ...(cancelledAt ? { revokedAt: isoDate(cancelledAt) } : {}),
      status: r.registration_status, // OVR-C.4-02
      firstRegisteredAt: a.first.published_at, // OVR-C.4-03
      lastUpdatedAt: a.last.published_at, // OVR-C.4-04
      lastSequenceNumber: a.last.sequence_number, // OVR-C.4-05
      intendedUses,
      certificates,
      registrationRecords,
      links: { self: wrpLink(wrpId), certificateEvents: `/certificate-events?wrp_id=${encodeURIComponent(wrpId)}` },
    };
    if (r.x_source) {
      const dates = [
        ...r.x_source.intendedUses.map((u) => u.createdAt),
        ...r.x_source.providedAttestations.map((p) => p.createdAt),
        ...a.certs.map((c) => c.parsed.validFrom),
      ].filter((x): x is string => !!x).sort();
      wrp.x_source = {
        id: r.x_source.id,
        ...(dates.length ? { earliestKnownAt: dates[0] } : {}),
        intendedUses: r.x_source.intendedUses.map((u) => ({ ...u, certificateBacked: iuMap.has(u.intendedUseId) })),
        providedAttestations: r.x_source.providedAttestations,
        // certificateRevocations of the record are in x_source of the certificates.
        ...(r.x_source.supervisoryAuthority ? { supervisoryAuthority: r.x_source.supervisoryAuthority } : {}),
      };
    }
    wrps.push(wrp);
  }

  // C.6: actsFor also lists the active or suspended WRPs that rely on an intermediary.
  const byId = new Map(wrps.map((w) => [w.wrpId, w]));
  for (const w of wrps) {
    if (w.status !== 'active' && w.status !== 'suspended') continue;
    const refs: WrpReference[] = [...w.usesIntermediaries];
    for (const s of w.services) for (const u of s.usesIntermediaries ?? []) refs.push({ identifier: u.identifier });
    for (const ref of refs) {
      const im = byId.get(ref.identifier);
      if (!im || im.actsFor.some((x) => x.identifier === w.wrpId)) continue;
      im.actsFor.push({ identifier: w.wrpId });
    }
  }
  for (const w of wrps) {
    w.actsFor.sort((x, y) => cmpKeys([x.identifier, x.serviceIdentifier ?? ''], [y.identifier, y.serviceIdentifier ?? '']));
    w.isIntermediary = w.isIntermediary || w.actsFor.length > 0;
  }

  wrps.sort((x, y) => cmpUtf8(x.wrpId, y.wrpId));
  return { asOf: events.length, evaluatedAt, wrps };
}

/**
 * Instants at which the register state of events 1..n changes without an
 * event: the start and end of validity of its certificates.
 */
export function validityBoundaries(events: LogEvent[]): number[] {
  const out = new Set<number>();
  for (const e of events) {
    if (e.event_type !== 'certificate_issued' || !e.certificate) continue;
    const p = parseArtifact(e.certificate);
    out.add(Date.parse(p.validFrom));
    if (p.validUntil) out.add(Date.parse(p.validUntil));
  }
  return [...out].sort((a, b) => a - b);
}

import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Credential, LogEvent, MultiLangString, RegistrationRecordPayload, RegistrationStatus } from '../common/types';
import { decodeJwsPayload, uniq } from '../common/util';
import { ParsedCertificate, parseArtifact } from '../hub/mapping';
import { EventLogService } from '../log/event-log.service';
import { credentialsOf, purposeOf } from '../register/derive';
import { RegisterService } from '../register/register.service';
import { SyncService } from '../sync/sync.service';

/** An intended use that requests the attestation. */
export interface RequestingUse {
  /** Absent for a registration certificate that names no intended use. */
  intendedUseId?: string;
  purpose: MultiLangString[];
  /** Normalised paths of the requested claims. */
  claims: string[];
  /** A registration certificate names the attestation for this use, not only the source's own list. */
  certificateBacked: boolean;
}

/** A relying party requests an attestation type for the first time. */
export interface AttestationRequest {
  /** The same for the same fact, however often it is derived. */
  id: string;
  wrpId: string;
  /** Its identifier in the source API. */
  sourceId?: string;
  /** wrpId and every other identifier the relying party is registered with. */
  identifiers: string[];
  name: string;
  status: RegistrationStatus;
  /** The relying party itself was first recorded in the same sync. */
  newWrp: boolean;
  format: string;
  /** vct or doctype. */
  type: string;
  uses: RequestingUse[];
  /** The event that first shows it. */
  eventId: string;
  sequenceNumber: string;
  publishedAt: string;
}

/** What a filter is matched against. */
export type CurrentRequest = Pick<AttestationRequest, 'wrpId' | 'identifiers' | 'format' | 'type'>;

interface Wrp {
  record: RegistrationRecordPayload;
  /** The record says what the source lists as intended uses (not so before MAPPING_VERSION 2). */
  hasList: boolean;
  /** "format type" of everything requested so far. */
  seen: Set<string>;
}

const typesOf = (c: Credential): string[] => c.meta.vct_values ?? (c.meta.doctype_value ? [c.meta.doctype_value] : []);
const keyOf = (format: string, type: string): string => JSON.stringify([format, type]);

/** Name-based UUID (RFC 9562, version 8) from SHA-256. */
function uuidOf(name: string): string {
  const b = createHash('sha256').update(name).digest().subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80;
  b[8] = (b[8] & 0x3f) | 0x80;
  return b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/**
 * Finds in the event log when a relying party first requests an attestation
 * type. The types are read from its registration certificates and from the
 * source's own list of intended uses in its registration records.
 *
 * The result depends only on the log (and on the ranges the sync marked, see
 * below), so nothing is stored and a restart finds the same requests again.
 *
 * What is new to the log but not new in the register is not reported: the
 * first sync, and syncs after a change of the mapping (SyncService.remaps).
 */
@Injectable()
export class AttestationRequestsService {
  private head = 0;
  private readonly wrps = new Map<string, Wrp>();
  private readonly found: AttestationRequest[] = [];
  private currentCache?: { key: string; requests: CurrentRequest[] };

  constructor(
    private readonly log: EventLogService,
    private readonly sync: SyncService,
    private readonly register: RegisterService,
  ) {}

  /** All requests up to the head of the log, oldest first. */
  all(): readonly AttestationRequest[] {
    while (this.head < this.log.head) this.readBatch();
    return this.found;
  }

  /** What every relying party requests now, by its registration certificates or the source's own list. */
  current(): CurrentRequest[] {
    const { n, evaluatedAt } = this.register.latest();
    const key = `${n}|${evaluatedAt}`;
    if (this.currentCache?.key !== key) {
      const out: CurrentRequest[] = [];
      for (const w of this.register.get(n, evaluatedAt).wrps) {
        if (w.status !== 'active') continue;
        const identifiers = uniq([w.wrpId, ...w.identifier.flatMap((i) => [i.semanticIdentifier, i.identifier])]);
        const seen = new Set<string>();
        for (const c of [
          ...w.intendedUses.filter((u) => u.status === 'active').flatMap((u) => u.credentials),
          ...(w.x_source?.intendedUses ?? []).filter((u) => !u.revocationDate || u.revocationDate > evaluatedAt).flatMap((u) => credentialsOf(u.requestedCredentials)),
        ]) {
          for (const type of typesOf(c)) {
            if (seen.has(keyOf(c.format, type))) continue;
            seen.add(keyOf(c.format, type));
            out.push({ wrpId: w.wrpId, identifiers, format: c.format, type });
          }
        }
      }
      this.currentCache = { key, requests: out };
    }
    return this.currentCache.requests;
  }

  /** Reads the events of one sync. They have the same publication time and become visible together. */
  private readBatch(): void {
    const start = this.head;
    const publishedAt = this.log.bySequence(start + 1)!.published_at;
    const batch: LogEvent[] = [];
    for (let e = this.log.bySequence(start + 1); e?.published_at === publishedAt; e = this.log.bySequence(start + 1 + batch.length)) batch.push(e);
    const baseline = start === 0 || this.sync.isRemap(start + 1);

    const byWrp = new Map<string, LogEvent[]>();
    const revoked = new Set<string>();
    for (const e of batch) {
      if (e.certificate_fingerprint) revoked.add(e.certificate_fingerprint);
      const list = byWrp.get(e.wrp_id);
      if (list) list.push(e);
      else byWrp.set(e.wrp_id, [e]);
    }
    const live = (c: ParsedCertificate): boolean => !revoked.has(c.fingerprint) && !(c.validUntil && c.validUntil <= publishedAt);
    const out: AttestationRequest[] = [];
    for (const [wrpId, events] of byWrp) out.push(...this.readWrp(wrpId, events, live, baseline));
    out.sort((a, b) => Number(a.sequenceNumber) - Number(b.sequenceNumber));
    this.found.push(...out);
    this.head = start + batch.length;
  }

  private readWrp(wrpId: string, events: LogEvent[], live: (c: ParsedCertificate) => boolean, baseline: boolean): AttestationRequest[] {
    let wrp = this.wrps.get(wrpId);
    const newWrp = !wrp;
    const recordEvent = events.find((e) => e.registration_record);
    // The first record that carries the list adds what was in the register before.
    let listIsNews = true;
    if (recordEvent) {
      const record = decodeJwsPayload<RegistrationRecordPayload>(recordEvent.registration_record!.encoded);
      listIsNews = !wrp || wrp.hasList;
      wrp = { record, hasList: !!record.x_source, seen: wrp?.seen ?? new Set() };
      this.wrps.set(wrpId, wrp);
    }
    // A certificate without any registration record is not of a WRP (OVR-C.3-02).
    if (!wrp || wrp.record.registration_status === 'cancelled') return [];

    const { record, seen } = wrp;
    const fresh = new Map<string, AttestationRequest & { report: boolean }>();
    const add = (e: LogEvent, useId: string | undefined, purpose: MultiLangString[], credentials: Credential[], certificateBacked: boolean): void => {
      for (const c of credentials) {
        for (const type of typesOf(c)) {
          const key = keyOf(c.format, type);
          if (seen.has(key)) continue;
          let r = fresh.get(key);
          if (!r) {
            r = {
              id: uuidOf(JSON.stringify([this.log.id.log_id, wrpId, c.format, type])),
              wrpId,
              ...(record.x_source ? { sourceId: record.x_source.id } : {}),
              identifiers: uniq([wrpId, ...record.identifier.flatMap((i) => [i.semanticIdentifier, ...(i.identifier ? [i.identifier] : [])])]),
              name: record.tradeName ?? record.legalPerson?.legalName[0] ?? wrpId,
              status: record.registration_status,
              newWrp,
              format: c.format,
              type,
              uses: [],
              eventId: e.event_id,
              sequenceNumber: e.sequence_number,
              publishedAt: e.published_at,
              report: !baseline && (certificateBacked || listIsNews),
            };
            fresh.set(key, r);
          }
          let use = r.uses.find((u) => u.intendedUseId === useId);
          if (!use) r.uses.push((use = { intendedUseId: useId, purpose, claims: [], certificateBacked: false }));
          use.claims = uniq([...use.claims, ...c.claims.map((cl) => cl.normalizedPath)]);
          use.certificateBacked ||= certificateBacked;
        }
      }
    };

    // Records come before certificates in a batch (PRO-5.6.2-02).
    for (const e of events) {
      if (e === recordEvent) {
        for (const u of record.x_source?.intendedUses ?? []) {
          if (u.revocationDate && u.revocationDate <= e.published_at) continue;
          add(e, u.intendedUseId, u.purpose, credentialsOf(u.requestedCredentials), false);
        }
      } else if (e.certificate) {
        const c = parseArtifact(e.certificate);
        if (!c.rc || !live(c)) continue;
        add(e, typeof c.rc.intended_use_id === 'string' ? c.rc.intended_use_id : undefined, purposeOf(c.rc.purpose), credentialsOf(c.rc.credentials), true);
      }
    }
    for (const key of fresh.keys()) seen.add(key);
    return [...fresh.values()].filter((r) => r.report).map(({ report: _, ...r }) => r);
  }
}

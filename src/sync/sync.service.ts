import { Inject, Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import * as fs from 'node:fs';
import { writeFileAtomic } from '../common/durable';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../config';
import { RegistrationRecordPayload } from '../common/types';
import { decodeJwsPayload, isoDate, jcs } from '../common/util';
import { SignerService } from '../crypto/signer.service';
import { EventLogService, NewEvent } from '../log/event-log.service';
import { HubClient, HubSnapshot } from '../hub/hub.client';
import { SourceTrustService } from '../hub/source-trust.service';
import {
  RecordContent,
  hubCertificateArtifact,
  mapRevocationReason,
  mapStatus,
  parseArtifact,
  recordContent,
  wrpIdOf,
} from '../hub/mapping';

interface SyncState {
  etag?: string;
  hubSyncedAt?: string | null;
  lastSuccessAt?: string;
  lastAttemptAt?: string;
  lastError?: string;
  lastAppended?: number;
  /** MAPPING_VERSION of the last snapshot applied. */
  mappingVersion?: number;
  /**
   * WRPs with a registration that is not cancelled and that the hub no longer
   * lists: when they were first absent, and from how many snapshots in a row.
   */
  missing?: Record<string, MissingWrp>;
  /**
   * Sequence numbers of the events appended because the mapping changed. They
   * are new to the log, but say nothing new about the register. `restates`:
   * certainly nothing, the records only gain what the new mapping adds.
   */
  remaps?: Array<{ from: number; to: number; restates?: true }>;
}

/**
 * Version of the mapping from hub data to record content. Raised when the
 * mapping changes, so that the next sync reads the hub in full even if the
 * hub itself is unchanged, and records what the new mapping adds.
 */
const MAPPING_VERSION = 3;

interface MissingWrp {
  since: string;
  snapshots: number;
  /** syncedAt of the last hub snapshot counted. */
  lastSnapshot: string | null;
}

/** `next` says all that `prev` says and at most adds members to it. */
function onlyAdds(prev: unknown, next: unknown): boolean {
  if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object') return prev === next;
  if (Array.isArray(prev) && prev.length !== (next as unknown[]).length) return false;
  return Object.entries(prev).every(([k, v]) => onlyAdds(v, (next as Record<string, unknown>)[k]));
}

/**
 * Turns the snapshots of the hub into events (clause 5.6). The hub only
 * shows its current state, so the middleware publishes what changed between
 * two snapshots:
 *  - registration_recorded when a WRP appears, when its registered
 *    information or status changes, or (status cancelled) when it has been
 *    absent from CANCEL_AFTER_SNAPSHOTS hub snapshots in a row and for at
 *    least CANCEL_AFTER_HOURS;
 *  - certificate_issued for every certificate not yet in the log;
 *  - certificate_revoked when the hub reports a certificate as revoked.
 * Within one batch records come first, then issuances, then revocations
 * (PRO-5.6.2-02, PRO-5.6.2-03).
 *
 * The log is append-only, so a wrong event can never be taken back. A
 * snapshot is therefore applied as a whole or not at all, and it is refused
 * (the sync fails and is tried again) when it is incomplete or when more
 * than MAX_MISSING_PERCENT of the registered WRPs are newly absent from it.
 * A hub status this mapping does not know never becomes a cancellation.
 */
@Injectable()
export class SyncService implements OnApplicationShutdown {
  private readonly log = new Logger(SyncService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private state: SyncState = {};
  private stateFile!: string;

  /** Content (without iss/iat/jti) of the current record per wrpId. */
  private records = new Map<string, RecordContent>();
  private issued = new Set<string>();
  private revoked = new Set<string>();

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly hub: HubClient,
    private readonly events: EventLogService,
    private readonly signer: SignerService,
    private readonly trust: SourceTrustService,
  ) {}

  init(): void {
    this.stateFile = path.join(this.cfg.dataDir, 'sync.json');
    if (fs.existsSync(this.stateFile)) this.state = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
    for (const e of this.events.upTo(this.events.head)) {
      if (e.event_type === 'registration_recorded' && e.registration_record) {
        const { iss: _i, iat: _t, jti: _j, ...content } = decodeJwsPayload<RegistrationRecordPayload>(e.registration_record.encoded);
        this.records.set(e.wrp_id, content);
      } else if (e.event_type === 'certificate_issued' && e.certificate) {
        this.issued.add(parseArtifact(e.certificate).fingerprint);
      } else if (e.event_type === 'certificate_revoked' && e.certificate_fingerprint) {
        this.revoked.add(e.certificate_fingerprint);
      }
    }
  }

  start(): void {
    void this.syncNow();
    this.timer = setInterval(() => void this.syncNow(), this.cfg.syncIntervalMs);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  status(): SyncState {
    return { ...this.state };
  }

  /** The event was appended because the mapping changed, not (or not only) because the register did. */
  isRemap(sequence: number): boolean {
    return (this.state.remaps ?? []).some((r) => sequence >= r.from && sequence <= r.to);
  }

  /** Runs one synchronisation; concurrent calls share the running one. */
  syncNow(): Promise<void> {
    this.running ??= this.run().finally(() => (this.running = undefined));
    return this.running;
  }

  private async run(): Promise<void> {
    this.state.lastAttemptAt = new Date().toISOString();
    await this.trust.refresh();
    try {
      const current = this.events.head > 0 && this.state.mappingVersion === MAPPING_VERSION;
      // A cancellation can fall due while the hub stays unchanged; it needs the list, not a 304.
      const due = Object.values(this.state.missing ?? {}).some((m) => this.cancellationDue(m));
      const snap = await this.hub.fetchAll(current && !due ? this.state.etag : undefined);
      if (snap === null) {
        this.log.log('Hub unchanged (ETag)');
        this.state.lastSuccessAt = new Date().toISOString();
        this.state.lastError = undefined;
        this.state.lastAppended = 0;
      } else {
        const appended = this.apply(snap, !current);
        this.state = {
          ...this.state,
          etag: snap.etag,
          mappingVersion: MAPPING_VERSION,
          hubSyncedAt: snap.syncedAt,
          lastSuccessAt: new Date().toISOString(),
          lastError: undefined,
          lastAppended: appended,
        };
        this.log.log(`Hub snapshot ${snap.syncedAt}: ${snap.wrps.length} WRPs, ${appended} new events, head ${this.events.head}`);
      }
    } catch (err) {
      this.state.lastError = err instanceof Error ? err.message : String(err);
      this.log.error(`Sync failed: ${this.state.lastError}`);
    }
    writeFileAtomic(this.stateFile, JSON.stringify(this.state, null, 2));
  }

  /** Both conditions for recording an absent WRP as cancelled are met. */
  private cancellationDue(m: MissingWrp): boolean {
    return m.snapshots >= this.cfg.cancelAfterSnapshots && Date.now() - Date.parse(m.since) >= this.cfg.cancelAfterHours * 3_600_000;
  }

  private apply(snap: HubSnapshot, remap: boolean): number {
    const today = isoDate(Date.now());
    const recordEvents: NewEvent[] = [];
    const issueEvents: Array<NewEvent & { _order: string }> = [];
    const revokeEvents: NewEvent[] = [];
    const seen = new Set<string>();
    const nextRecords = new Map<string, RecordContent>();
    // With another mapping than last time: whether the records only gain what it adds.
    let restates = remap && this.events.head > 0;

    for (const w of snap.wrps) {
      const wrpId = wrpIdOf(w);
      if (!wrpId) {
        this.log.warn(`Hub WRP ${w.id} has no identifier usable as wrpId; skipped`);
        continue;
      }
      if (seen.has(wrpId)) {
        this.log.warn(`Hub lists wrpId ${wrpId} twice; second entry ${w.id} skipped`);
        continue;
      }
      seen.add(wrpId);

      const prev = this.records.get(wrpId);
      let status = mapStatus(w.status);
      if (!status) {
        // Not a reason to cancel: keep the recorded status, or wait with a WRP that is new.
        if (!prev) {
          this.log.warn(`Hub WRP ${wrpId} has unknown status ${JSON.stringify(w.status)}; not recorded yet`);
          continue;
        }
        this.log.warn(`Hub WRP ${wrpId} has unknown status ${JSON.stringify(w.status)}; status ${prev.registration_status} kept`);
        status = prev.registration_status;
      }
      const content = recordContent(w, wrpId, this.cfg.publicBaseUrl, this.cfg.defaultServiceIdentifier, prev, today, status);
      if (!prev || jcs(prev) !== jcs(content)) {
        restates &&= !!prev && onlyAdds(prev, content);
        recordEvents.push(this.recordEvent(content));
        nextRecords.set(wrpId, content);
      }

      for (const c of w.certificates) {
        let parsed;
        try {
          parsed = parseArtifact(hubCertificateArtifact(c));
        } catch (err) {
          this.log.warn(`Certificate of ${wrpId} not parseable; skipped (${(err as Error).message})`);
          continue;
        }
        if (parsed.subjectId && parsed.subjectId !== wrpId) {
          this.log.warn(`Certificate ${parsed.fingerprint} names ${parsed.subjectId}, hub lists it for ${wrpId}`);
        }
        if (!this.issued.has(parsed.fingerprint) && !issueEvents.some((e) => e._order.endsWith(parsed.fingerprint))) {
          issueEvents.push({
            event_type: 'certificate_issued',
            wrp_id: wrpId,
            certificate: parsed.artifact,
            _order: `${parsed.validFrom}|${parsed.fingerprint}`,
          });
        }
        if (c.status === 'revoked' && !this.revoked.has(parsed.fingerprint) && !revokeEvents.some((e) => e.certificate_fingerprint === parsed.fingerprint)) {
          revokeEvents.push({
            event_type: 'certificate_revoked',
            wrp_id: wrpId,
            certificate_fingerprint: parsed.fingerprint,
            effective_at: c.revokedAt ? new Date(c.revokedAt).toISOString() : new Date().toISOString(),
            revocation_reason: mapRevocationReason(c.revocationReason),
          });
        }
      }
    }

    // WRPs that the hub no longer lists. Their registration is recorded as
    // cancelled only after they stayed away for several snapshots and long
    // enough: the hub can publish several snapshots within a few hours.
    const registered = [...this.records].filter(([, r]) => r.registration_status !== 'cancelled');
    const absent = registered.filter(([wrpId]) => !seen.has(wrpId));
    // At least one, so that a small register can still lose a WRP.
    const allowed = Math.max(1, Math.floor((registered.length * this.cfg.maxMissingPercent) / 100));
    // Those absent before were accepted with an earlier snapshot. Counted again, they would add up
    // while they wait for their cancellation, and a refused snapshot cancels nobody.
    const lost = absent.filter(([wrpId]) => !this.state.missing?.[wrpId]).length;
    if (lost > allowed) {
      throw new Error(
        `Hub snapshot ${snap.syncedAt} refused: ${lost} of ${registered.length} registered WRPs are newly absent ` +
          `(at most ${allowed} accepted, MAX_MISSING_PERCENT=${this.cfg.maxMissingPercent})`,
      );
    }
    const missing: Record<string, MissingWrp> = {};
    for (const [wrpId, prev] of absent) {
      const m = this.state.missing?.[wrpId];
      const entry: MissingWrp = !m
        ? { since: new Date().toISOString(), snapshots: 1, lastSnapshot: snap.syncedAt }
        : m.lastSnapshot === snap.syncedAt
          ? m // the same hub snapshot read again
          : { since: m.since, snapshots: m.snapshots + 1, lastSnapshot: snap.syncedAt };
      if (!this.cancellationDue(entry)) {
        missing[wrpId] = entry;
        this.log.warn(
          `WRP ${wrpId} not listed by the hub since ${entry.since} (${entry.snapshots} snapshots; ` +
            `cancelled after ${this.cfg.cancelAfterSnapshots} and ${this.cfg.cancelAfterHours} hours)`,
        );
        continue;
      }
      const services = (prev.services ?? []).map((s) => ({ ...s, status: 'revoked' as const, revokedAt: s.revokedAt ?? today }));
      const content: RecordContent = { ...prev, registration_status: 'cancelled', services };
      restates = false;
      recordEvents.push(this.recordEvent(content));
      nextRecords.set(wrpId, content);
      this.log.warn(`WRP ${wrpId} not listed by the hub since ${entry.since}; registration recorded as cancelled`);
    }

    issueEvents.sort((a, b) => (a._order < b._order ? -1 : a._order > b._order ? 1 : 0));
    const batch: NewEvent[] = [...recordEvents, ...issueEvents.map(({ _order, ...e }) => e), ...revokeEvents];
    if (remap && batch.length) {
      // Saved before the events, so that they never appear without the mark. Marks beyond
      // the head are left over from a batch that was not written.
      const from = this.events.head + 1;
      const mark = { from, to: this.events.head + batch.length, ...(restates && batch.length === recordEvents.length ? { restates: true as const } : {}) };
      this.state.remaps = [...(this.state.remaps ?? []).filter((r) => r.to < from), mark];
      writeFileAtomic(this.stateFile, JSON.stringify(this.state, null, 2));
    }
    const appended = this.events.append(batch);
    this.state.missing = Object.keys(missing).length ? missing : undefined;

    for (const [k, v] of nextRecords) this.records.set(k, v);
    for (const e of appended) {
      if (e.event_type === 'certificate_issued' && e.certificate) this.issued.add(parseArtifact(e.certificate).fingerprint);
      if (e.event_type === 'certificate_revoked' && e.certificate_fingerprint) this.revoked.add(e.certificate_fingerprint);
    }
    return appended.length;
  }

  private recordEvent(content: RecordContent): NewEvent {
    const iat = Math.floor(Date.now() / 1000);
    const payload: RegistrationRecordPayload = { iss: this.cfg.publicBaseUrl, iat, jti: randomUUID(), ...content };
    return {
      event_type: 'registration_recorded',
      wrp_id: content.sub,
      registration_record: { media_type: 'application/jwt', encoded: this.signer.signJws('wrp-registration+jwt', payload as unknown as Record<string, unknown>, iat) },
    };
  }
}

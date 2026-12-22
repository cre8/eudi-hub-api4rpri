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
import {
  RecordContent,
  hubCertificateArtifact,
  mapRevocationReason,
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
}

/**
 * Turns the snapshots of the hub into events (clause 5.6). The hub only
 * shows its current state, so the middleware publishes what changed between
 * two snapshots:
 *  - registration_recorded when a WRP appears, when its registered
 *    information or status changes, or (status cancelled) when it disappears;
 *  - certificate_issued for every certificate not yet in the log;
 *  - certificate_revoked when the hub reports a certificate as revoked.
 * Within one batch records come first, then issuances, then revocations
 * (PRO-5.6.2-02, PRO-5.6.2-03).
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

  /** Runs one synchronisation; concurrent calls share the running one. */
  syncNow(): Promise<void> {
    this.running ??= this.run().finally(() => (this.running = undefined));
    return this.running;
  }

  private async run(): Promise<void> {
    this.state.lastAttemptAt = new Date().toISOString();
    try {
      const snap = await this.hub.fetchAll(this.events.head > 0 ? this.state.etag : undefined);
      if (snap === null) {
        this.log.log('Hub unchanged (ETag)');
        this.state.lastSuccessAt = new Date().toISOString();
        this.state.lastError = undefined;
        this.state.lastAppended = 0;
      } else {
        const appended = this.apply(snap);
        this.state = {
          ...this.state,
          etag: snap.etag,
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

  private apply(snap: HubSnapshot): number {
    const today = isoDate(Date.now());
    const recordEvents: NewEvent[] = [];
    const issueEvents: Array<NewEvent & { _order: string }> = [];
    const revokeEvents: NewEvent[] = [];
    const seen = new Set<string>();
    const nextRecords = new Map<string, RecordContent>();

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
      const content = recordContent(w, wrpId, this.cfg.publicBaseUrl, this.cfg.defaultServiceIdentifier, prev, today);
      if (!prev || jcs(prev) !== jcs(content)) {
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

    // WRPs that are no longer listed by the hub: their registration ends.
    for (const [wrpId, prev] of this.records) {
      if (seen.has(wrpId) || prev.registration_status === 'cancelled') continue;
      const services = (prev.services ?? []).map((s) => ({ ...s, status: 'revoked' as const, revokedAt: s.revokedAt ?? today }));
      const content: RecordContent = { ...prev, registration_status: 'cancelled', services };
      recordEvents.push(this.recordEvent(content));
      nextRecords.set(wrpId, content);
      this.log.warn(`WRP ${wrpId} no longer listed by the hub; registration recorded as cancelled`);
    }

    issueEvents.sort((a, b) => (a._order < b._order ? -1 : a._order > b._order ? 1 : 0));
    const batch: NewEvent[] = [...recordEvents, ...issueEvents.map(({ _order, ...e }) => e), ...revokeEvents];
    const appended = this.events.append(batch);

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

import type { LogEvent, RegistrationRecordPayload } from '../common/types';
import { decodeJwsPayload } from '../common/util';
import { partyOfRecord } from './adapter';
import type { Certificate, IntendedUse, ProvidedAttestation, RegisterEvent, RelyingParty } from './types';

type Dated = Pick<RelyingParty, 'id' | 'name' | 'uses' | 'provides' | 'certificates'>;

function useLabel(rp: Pick<RelyingParty, 'uses'>, useId: string): string {
  const use = rp.uses.find((u) => u.id === useId);
  const purpose = use?.purpose.en ?? use?.purpose.de;
  return purpose ? `"${purpose.length > 90 ? `${purpose.slice(0, 87)}…` : purpose}"` : useId;
}

/**
 * Whether a revocation is in effect at the given time. The register also gives revocation
 * dates that lie ahead of its sync time, for certificates it still lists as valid.
 */
export const revokedBy = (c: { revokedAt: string | null }, at: string): boolean => !!c.revokedAt && c.revokedAt <= at;

/**
 * Events the register itself dates: registrations and revocations. A revocation dated
 * after `syncedAt`, the time of the register's state, is scheduled and not yet done.
 */
export function registerEvents(rps: Dated[], syncedAt: string): RegisterEvent[] {
  const events: RegisterEvent[] = [];
  for (const rp of rps) {
    const base = { source: 'register' as const, rpId: rp.id, rpName: rp.name };
    const dates = [
      ...rp.uses.map((u) => u.createdAt),
      ...rp.provides.map((a) => a.createdAt),
      ...rp.certificates.map((c) => c.validFrom),
    ].sort();
    if (dates[0]) events.push({ ...base, at: dates[0], kind: 'rp-first-seen', detail: '' });
    for (const u of rp.uses) {
      events.push({ ...base, at: u.createdAt, kind: 'use-registered', purpose: u.purpose, detail: useLabel(rp, u.id) });
    }
    for (const a of rp.provides) {
      events.push({ ...base, at: a.createdAt, kind: 'attestation-registered', detail: a.type });
    }
    for (const c of rp.certificates) {
      if (c.revokedAt) {
        events.push({
          ...base,
          at: c.revokedAt,
          kind: revokedBy(c, syncedAt) ? 'certificate-revoked' : 'certificate-revocation-scheduled',
          detail: `${c.kind}${c.reason ? ` (${c.reason})` : ''}`,
        });
      }
    }
  }
  return events;
}

/**
 * Changes only visible by comparing two register states: parties or entries that disappear and
 * status changes. Additions are left to registerEvents, which knows their real date,
 * except for parties, which have no creation date in the register.
 */
export function snapshotChanges(before: RelyingParty[], after: RelyingParty[], date: string): RegisterEvent[] {
  const events: RegisterEvent[] = [];
  const prev = new Map(before.map((r) => [r.id, r]));
  const next = new Map(after.map((r) => [r.id, r]));
  const push = (rp: RelyingParty, kind: RegisterEvent['kind'], detail: string) =>
    events.push({ at: date, kind, source: 'snapshot', rpId: rp.id, rpName: rp.name, detail });

  for (const [id, rp] of next) {
    const old = prev.get(id);
    if (!old) {
      push(rp, 'rp-added', '');
      continue;
    }
    if (old.status !== rp.status) push(rp, 'rp-status', `${old.status} → ${rp.status}`);
    const oldUses = new Map(old.uses.map((u) => [u.id, u]));
    const newUses = new Set(rp.uses.map((u) => u.id));
    for (const u of rp.uses) {
      const o = oldUses.get(u.id);
      if (o && o.status !== u.status) push(rp, 'use-status', `${useLabel(rp, u.id)}: ${o.status} → ${u.status}`);
    }
    for (const o of old.uses) if (!newUses.has(o.id)) push(rp, 'use-removed', useLabel(old, o.id));
    const newAtt = new Set(rp.provides.map((a) => a.id));
    for (const a of old.provides) if (!newAtt.has(a.id)) push(rp, 'attestation-removed', a.type);
  }
  for (const [id, rp] of prev) if (!next.has(id)) push(rp, 'rp-removed', '');
  return events;
}

/** A change found while reading the log. The party is named only when the events are asked for: by its latest name. */
type Change = Pick<RegisterEvent, 'at' | 'kind' | 'detail'> & { wrpId: string };

/** Everything the records of one WRP have said so far. */
interface Seen {
  wrpId: string;
  /** Time of the first record, in place of a date the hub does not give. */
  firstSeen: string;
  latest: RelyingParty;
  /** The latest record has the hub's own list of uses and attestations (logs of early versions do not). */
  detailed: boolean;
  /** Every intended use and attestation ever recorded, with its latest data. */
  uses: Map<string, IntendedUse>;
  provides: Map<string, ProvidedAttestation>;
}

/** Records name no id for an attestation: format, type and date stand in for it, counted if the same comes twice. */
function withIds(provides: ProvidedAttestation[]): ProvidedAttestation[] {
  const count = new Map<string, number>();
  return provides.map((a) => {
    const key = JSON.stringify([a.format, a.rawType, a.createdAt]);
    count.set(key, (count.get(key) ?? 0) + 1);
    return { ...a, id: `${key}#${count.get(key)}` };
  });
}

/**
 * The history of the register, read from the event log. The log is append-only, so every
 * record is read once: `read` takes the events since the last call.
 *
 * What the register dates itself (registerEvents) covers everything ever recorded, so an
 * entry that is removed later keeps its history. A revocation that was announced and
 * withdrawn again leaves no trace, because only the latest date counts.
 */
export class RegisterHistory {
  private readonly parties = new Map<string, Seen>();
  private readonly changes: Change[] = [];
  private readonly states = new Set<string>();
  /** The first batch of the log is the register as it was found, not a change. */
  private firstBatch?: string;
  /** Events of the log read so far. */
  private count = 0;

  get length(): number {
    return this.count;
  }

  /** How many different register states the log has recorded. */
  get recordedStates(): number {
    return this.states.size;
  }

  read(events: LogEvent[]): void {
    for (const e of events) {
      this.count++;
      this.firstBatch ??= e.published_at;
      this.states.add(e.published_at);
      if (e.event_type === 'registration_recorded' && e.registration_record) {
        this.record(e.wrp_id, e.published_at, decodeJwsPayload<RegistrationRecordPayload>(e.registration_record.encoded));
      }
    }
  }

  private record(wrpId: string, at: string, r: RegistrationRecordPayload): void {
    const seen = this.parties.get(wrpId);
    const before = seen?.latest;
    const after = partyOfRecord(r, seen?.firstSeen ?? at);
    after.provides = withIds(after.provides);
    const detailed = !!r.x_source;
    const gone = (rp: RelyingParty) => rp.status === 'cancelled';

    if (at !== this.firstBatch) {
      // A cancelled registration stays in the log, but for the register it is a party that has gone.
      // Uses and attestations are compared only when both records have the hub's list of them.
      const view = (rp: RelyingParty) => (gone(rp) ? [] : [{ ...rp, id: wrpId, ...(detailed && seen?.detailed ? {} : { uses: [], provides: [] }) }]);
      const found = snapshotChanges(before ? view(before) : [], view(after), at);
      for (const { kind, detail } of found) this.changes.push({ wrpId, at, kind, detail });
    }

    const next: Seen = seen ?? { wrpId, firstSeen: at, latest: after, detailed, uses: new Map(), provides: new Map() };
    next.latest = after;
    next.detailed = detailed;
    for (const u of after.uses) next.uses.set(u.id, u);
    for (const a of after.provides) next.provides.set(a.id, a);
    this.parties.set(wrpId, next);
  }

  /**
   * All events, newest first. `certificates` gives every certificate issued to a WRP, `earlier`
   * the changes seen before the log began.
   */
  events(certificates: (wrpId: string) => Certificate[], syncedAt: string, earlier: RegisterEvent[] = []): RegisterEvent[] {
    const parties = [...this.parties.values()].sort((a, b) => (a.latest.id < b.latest.id ? -1 : 1));
    const dated = parties.map((p): Dated => {
      const current = new Set(p.latest.provides.map((a) => a.id));
      return {
        id: p.latest.id,
        name: p.latest.name,
        uses: [...p.uses.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
        provides: [...p.latest.provides, ...[...p.provides.values()].filter((a) => !current.has(a.id))],
        certificates: certificates(p.wrpId),
      };
    });

    const nameById = new Map(parties.map((p) => [p.latest.id, p.latest.name]));
    // Within one state by party, and parties that have gone last, as snapshotChanges lists them.
    const order = (e: RegisterEvent) => `${e.at}${e.kind === 'rp-removed' ? 1 : 0}${e.rpId}`;
    const changes = this.changes
      .map(({ wrpId, ...c }): RegisterEvent => {
        const { id, name } = this.parties.get(wrpId)!.latest;
        return { ...c, source: 'snapshot', rpId: id, rpName: name };
      })
      .sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));

    return [...registerEvents(dated, syncedAt), ...earlier.map((e) => ({ ...e, rpName: nameById.get(e.rpId) ?? e.rpName })), ...changes].sort((a, b) =>
      a.at < b.at ? 1 : a.at > b.at ? -1 : 0,
    );
  }
}

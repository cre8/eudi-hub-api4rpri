import type { LogEvent, RegistrationRecordPayload } from '../common/types';
import { decodeJwsPayload } from '../common/util';
import { partyOfRecord } from './adapter';
import type { DetailChange } from './contract';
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

/** What of the party itself is different. The order of a list says nothing, and contact data is named but not repeated. */
export function detailChanges(before: RelyingParty, after: RelyingParty): DetailChange[] {
  const out: DetailChange[] = [];
  const compare = (detail: DetailChange['detail'], of: (rp: RelyingParty) => string[], show = true) => {
    const [was, is] = [new Set(of(before)), new Set(of(after))];
    const removed = [...was].filter((x) => !is.has(x));
    const added = [...is].filter((x) => !was.has(x));
    if (removed.length || added.length) out.push({ detail, ...(show ? { removed, added } : {}) });
  };
  compare('name', (rp) => [rp.name]);
  compare('legalNames', (rp) => rp.legalNames);
  compare('country', (rp) => [rp.country].filter(Boolean));
  compare('sector', (rp) => [rp.isPublic ? 'public' : 'private']);
  compare('entitlements', (rp) => rp.entitlements);
  compare('authority', (rp) => (rp.authority ? [rp.authority.name] : []));
  compare('infoUris', (rp) => rp.infoUris);
  compare('supportUris', (rp) => rp.supportUris);
  compare('description', (rp) => [JSON.stringify([rp.description.en, rp.description.de])], false);
  compare('emails', (rp) => rp.emails, false);
  compare('phones', (rp) => rp.phones, false);
  return out;
}

/** A change found while reading the log. The party is named only when the events are asked for: by its latest name. */
type Change = Pick<RegisterEvent, 'at' | 'kind' | 'detail' | 'changes'> & { wrpId: string };

/** A cancelled registration is one the register no longer has. */
const gone = (rp: RelyingParty): boolean => rp.status === 'cancelled';

/** What the latest record of one wrpId says. */
interface Registration {
  party: RelyingParty;
  /** The record has the hub's own list of uses and attestations (logs of early versions do not). */
  detailed: boolean;
}

/** Everything the records of one party have said so far. */
interface Seen {
  /** By wrpId, the latest recorded last. Several when the party moved to another wrpId. */
  registrations: Map<string, Registration>;
  /** Time of the first record, in place of a date the hub does not give. */
  firstSeen: string;
  /** The registration that counts: the latest one that is not cancelled, if there is one. */
  latest: RelyingParty;
  detailed: boolean;
  /** Every intended use and attestation ever recorded, with its latest data. */
  uses: Map<string, IntendedUse>;
  provides: Map<string, ProvidedAttestation>;
  /**
   * By credential family, the uses that asked for it, with the type. `at` only for a credential that was
   * added to a known use, and says when that was seen; otherwise the use's own date counts.
   */
  asked: Map<string, Map<string, { type: string; at?: string }>>;
}

/** For attestations of records without their ids: format, type and date stand in for the id, counted if the same comes twice. */
function standInIds(provides: ProvidedAttestation[]): string[] {
  const count = new Map<string, number>();
  return provides.map((a) => {
    const key = JSON.stringify([a.format, a.rawType, a.createdAt]);
    count.set(key, (count.get(key) ?? 0) + 1);
    return `${key}#${count.get(key)}`;
  });
}

/** Gives the attestations known under a stand-in the id that a later record has for them. */
function nameAttestations(seen: Seen, ids: Map<string, string>): void {
  const named = (a: ProvidedAttestation) => ({ ...a, id: ids.get(a.id) ?? a.id });
  for (const r of seen.registrations.values()) r.party.provides = r.party.provides.map(named);
  seen.provides = new Map([...seen.provides.values()].map(named).map((a) => [a.id, a]));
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
  /** By wrpId; a party that moved is there under each of its wrpIds. */
  private readonly parties = new Map<string, Seen>();
  private readonly byHubId = new Map<string, Seen>();
  private readonly changes: Change[] = [];
  private readonly states = new Set<string>();
  /** The first batch of the log is the register as it was found, not a change. */
  private firstBatch?: string;
  /** Events of the log read so far. */
  private count = 0;

  get length(): number {
    return this.count;
  }

  /** How many different register states the log has recorded. `restated`: times of batches that are none (see SyncState.remaps). */
  recordedStates(restated: string[] = []): number {
    return this.states.size - restated.filter((at) => this.states.has(at)).length;
  }

  /** `remapped`: the event was appended because the mapping of hub data changed (SyncService.isRemap). */
  read(events: LogEvent[], remapped: (sequence: number) => boolean = () => false): void {
    for (const e of events) {
      this.count++;
      this.firstBatch ??= e.published_at;
      if (e.event_type === 'registration_recorded' && e.registration_record) {
        const r = decodeJwsPayload<RegistrationRecordPayload>(e.registration_record.encoded);
        const restates = !!r.x_source && this.parties.get(e.wrp_id)?.detailed === false;
        this.record(e.wrp_id, e.published_at, r, remapped(Number(e.sequence_number)));
        // An early version recorded every party again to add x_source: the register had not changed.
        if (restates) continue;
      }
      this.states.add(e.published_at);
    }
  }

  private record(wrpId: string, at: string, r: RegistrationRecordPayload, remapped: boolean): void {
    const hubId = r.x_source?.id;
    let seen = this.parties.get(wrpId);
    if (!seen && hubId) {
      // The hub's id stays when a party moves to another wrpId, for example with its country.
      const moved = this.byHubId.get(hubId);
      if (moved?.latest.id === hubId) seen = moved;
    }
    const before = seen?.latest;
    const party = partyOfRecord(r, seen?.firstSeen ?? at);
    const standIns = standInIds(party.provides);
    if (seen) nameAttestations(seen, new Map(party.provides.flatMap((a, i) => (a.id ? [[standIns[i]!, a.id]] : []))));
    party.provides = party.provides.map((a, i) => ({ ...a, id: a.id || standIns[i]! }));

    const registrations = seen?.registrations ?? new Map<string, Registration>();
    registrations.delete(wrpId);
    registrations.set(wrpId, { party, detailed: !!r.x_source });
    const all = [...registrations.values()];
    const { party: after, detailed } = all.filter((x) => !gone(x.party)).at(-1) ?? all.at(-1)!;

    if (at !== this.firstBatch) {
      // A cancelled registration stays in the log, but for the register it is a party that has gone.
      // Uses and attestations are compared only when both records have the hub's list of them.
      const view = (rp: RelyingParty) => (gone(rp) ? [] : [{ ...rp, id: wrpId, ...(detailed && seen?.detailed ? {} : { uses: [], provides: [] }) }]);
      const found = snapshotChanges(before ? view(before) : [], view(after), at);
      for (const { kind, detail } of found) this.changes.push({ wrpId, at, kind, detail });
      // A new mapping can read the same hub data differently: that is no change of the party.
      if (before && !gone(before) && !gone(after) && !remapped && detailed === seen?.detailed) {
        const changes = detailChanges(before, after);
        if (changes.length) this.changes.push({ wrpId, at, kind: 'rp-changed', detail: changes.map((c) => c.detail).join(', '), changes });
      }
    }

    const next: Seen = seen ?? { registrations, firstSeen: at, latest: after, detailed, uses: new Map(), provides: new Map(), asked: new Map() };
    next.latest = after;
    next.detailed = detailed;
    for (const u of after.uses) {
      const known = next.uses.get(u.id);
      for (const c of u.credentials) {
        let asked = next.asked.get(c.family);
        if (!asked) next.asked.set(c.family, (asked = new Map()));
        if (!asked.has(u.id)) asked.set(u.id, { type: c.type, ...(known && !remapped ? { at } : {}) });
      }
      next.uses.set(u.id, u);
    }
    for (const a of after.provides) next.provides.set(a.id, a);
    this.parties.set(wrpId, next);
    if (hubId) this.byHubId.set(hubId, next);
  }

  /**
   * All events, newest first. `certificates` gives every certificate issued to a WRP, `earlier`
   * the changes seen before the log began.
   */
  events(certificates: (wrpId: string) => Certificate[], syncedAt: string, earlier: RegisterEvent[] = []): RegisterEvent[] {
    const parties = [...new Set(this.parties.values())].sort((a, b) => (a.latest.id < b.latest.id ? -1 : 1));
    const dated = parties.map((p): Dated => {
      const current = new Set(p.latest.provides.map((a) => a.id));
      return {
        id: p.latest.id,
        name: p.latest.name,
        uses: [...p.uses.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
        provides: [...p.latest.provides, ...[...p.provides.values()].filter((a) => !current.has(a.id))],
        certificates: [...p.registrations.keys()].flatMap(certificates),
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

    const requests = parties.flatMap((p) =>
      [...p.asked].map(([family, uses]): RegisterEvent => {
        const all = [...uses].map(([id, { type, at }]) => ({ at: at ?? p.uses.get(id)!.createdAt, source: at ? ('snapshot' as const) : ('register' as const), detail: type }));
        const first = all.reduce((x, y) => (y.at < x.at ? y : x));
        return { ...first, kind: 'credential-requested', rpId: p.latest.id, rpName: p.latest.name, family };
      }),
    );

    return [...requests, ...registerEvents(dated, syncedAt), ...earlier.map((e) => ({ ...e, rpName: nameById.get(e.rpId) ?? e.rpName })), ...changes].sort((a, b) =>
      a.at < b.at ? 1 : a.at > b.at ? -1 : 0,
    );
  }
}

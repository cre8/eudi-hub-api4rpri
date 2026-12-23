import type { RegisterEvent, RelyingParty } from './types.ts';

function useLabel(rp: RelyingParty, useId: string): string {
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
export function registerEvents(rps: RelyingParty[], syncedAt: string): RegisterEvent[] {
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
      events.push({ ...base, at: u.createdAt, kind: 'use-registered', useId: u.id, detail: useLabel(rp, u.id) });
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
 * Changes only visible by comparing two crawls: parties or entries that disappear and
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

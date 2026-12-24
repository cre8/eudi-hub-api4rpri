import type { Analytics, ClaimStats, FamilyStats, UseRef } from './analytics';
import type { EventView, FamilyCount, FieldCount, Page, PartyList, PartyRef, UseView } from './contract';
import type { IntendedUse, RegisterEvent, RelyingParty } from './types';

/* The pieces the answers are made of, in the shapes of contract.ts. */

export interface Paging {
  offset: number;
  limit: number;
}

/** Lists of party names in statistics are cut here; the reader links to the search for the rest. */
const PARTY_LIST = 50;

export const partyRef = (rp: RelyingParty): PartyRef => ({ id: rp.id, name: rp.name });

export function partyList(a: Analytics, ids: Iterable<string>): PartyList {
  const all = [...ids];
  return { total: all.length, items: all.slice(0, PARTY_LIST).map((id) => partyRef(a.rp(id)!)) };
}

/** One page of a list; only the entries on it are converted. */
export function pageOf<S, T>(all: S[], { offset, limit }: Paging, view: (x: S) => T): Page<T> {
  return { total: all.length, offset, limit, items: all.slice(offset, offset + limit).map(view) };
}

export const useView = (rp: RelyingParty, u: IntendedUse): UseView => ({
  id: u.id,
  party: partyRef(rp),
  status: u.status,
  createdAt: u.createdAt,
  purpose: u.purpose,
  privacyPolicy: u.privacyPolicy,
  categories: u.categories,
  credentials: u.credentials.map((c) => ({ format: c.format, type: c.type, family: c.family, claims: c.claims.map((cl) => cl.key) })),
});

export const useRefView = (u: UseRef): UseView => useView(u.rp, u.use);

export const familyCount = (f: FamilyStats): FamilyCount => ({
  id: f.family.id,
  requestedBy: f.requestedBy.size,
  uses: f.uses,
  providedBy: f.providedBy.size,
});

export const fieldCountOf = (c: ClaimStats): FieldCount => ({ key: c.key, uses: c.uses, parties: c.rps.size, viaWhole: c.viaWhole.size });

export const eventView = (e: RegisterEvent): EventView => ({
  at: e.at,
  kind: e.kind,
  source: e.source,
  party: { id: e.rpId, name: e.rpName },
  ...(e.purpose ? { purpose: e.purpose } : {}),
  detail: e.detail,
  ...(e.family ? { family: e.family } : {}),
  ...(e.changes ? { changes: e.changes } : {}),
});

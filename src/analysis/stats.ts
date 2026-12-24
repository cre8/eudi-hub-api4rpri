import { CLAIM_ALIASES, lookup } from './aliases';
import { type Analytics, type ClaimStats, type UseRef, rolesOf, weekOf, weeksBetween } from './analytics';
import { CATEGORIES, OTHER_CATEGORY } from './categories';
import type {
  CombinationsStats,
  CredentialStats,
  CredentialsStats,
  EcosystemStats,
  FieldInfo,
  FieldStats,
  FieldsStats,
  MedianOf,
  OverviewStats,
  Role,
  ServiceLinks,
  Vocabulary,
} from './contract';
import { CLAIM_PARENTS, FIELD_NAMES, childrenOf, fieldGroup, fieldLabel, hasFieldLabel, isAgeCheck } from './fields';
import { revokedBy } from './history';
import { QUALITY_RULES } from './quality';
import type { RegisterEvent } from './types';
import { eventView, familyCount, fieldCountOf, pageOf, partyList, partyRef, useRefView } from './views';

/* The statistics, one function per resource. Orders and tie-breaks are part of what the pages show. */

/** The most requested fields of a family that head the columns of a table. */
const COLUMNS = 18;
const FIELD_PARTIES = 100;
const COMBINATION_FIELDS = 16;
const COMBINATION_PAIRS = 20;
const TOGETHER = 20;
const PURPOSE_USES = 50;
const FIELD_USES = 50;
/** A graph with more parties cannot be read; it shows those with the most connections. */
const GRAPH_PARTIES = 200;
const EXPIRING = 100;
/** Months of the expiry chart at most: X.509 has "no expiry" dates in the year 9999. */
const EXPIRY_MONTHS = 600;

const DAY = 864e5;
const CATEGORY_IDS = [...CATEGORIES, OTHER_CATEGORY].map((c) => c.id);
const partiesOf = (uses: UseRef[]) => new Set(uses.map((u) => u.rp.id));

/** Counts by key, in the order the keys first come up. */
function tally<T>(keys: Iterable<T>): Map<T, number> {
  const out = new Map<T, number>();
  for (const k of keys) out.set(k, (out.get(k) ?? 0) + 1);
  return out;
}

const mostFirst = <T>(counts: Map<T, number>): [T, number][] => [...counts].sort((x, y) => y[1] - x[1]);

/** The family asked for, or the PID when the register has no such family. */
export const familyOr = (a: Analytics, family: string | undefined): string => (family && a.families.has(family) ? family : 'pid');

/** Credentials somebody asks for, by demand. */
const askedFamilies = (a: Analytics) =>
  a
    .familiesByDemand()
    .filter((f) => f.uses > 0)
    .map((f) => f.family.id);

export function vocabulary(a: Analytics, links: ServiceLinks): Vocabulary {
  const keys = new Set<string>();
  for (const [family, wholes] of Object.entries(CLAIM_PARENTS)) {
    for (const whole of Object.keys(wholes)) {
      keys.add(`${family}|${whole}`);
      for (const part of childrenOf(`${family}|${whole}`)!) keys.add(part);
    }
  }
  for (const u of a.uses) {
    for (const k of u.claims) keys.add(k);
    for (const k of u.registered) keys.add(k);
  }
  const claimAliases: Record<string, string> = {};
  for (const [family, map] of Object.entries(CLAIM_ALIASES)) {
    for (const [from, to] of Object.entries(map)) claimAliases[`${family}|${from}`] = to;
  }
  return {
    links,
    families: [...a.families.values()].map(({ family: f }) => ({
      id: f.id,
      label: { en: a.familyLabel(f.id, 'en'), de: a.familyLabel(f.id, 'de') },
      ...(f.description ? { description: { en: f.description, de: f.descriptionDe ?? f.description } } : {}),
      types: f.types,
    })),
    fields: [...keys].map((key): FieldInfo => {
      const parts = childrenOf(key);
      return {
        key,
        label: { en: fieldLabel(key, 'en'), de: fieldLabel(key, 'de') },
        named: hasFieldLabel(key),
        group: fieldGroup(key),
        ...(parts ? { parts } : {}),
      };
    }),
    fieldNames: FIELD_NAMES,
    categories: [...CATEGORIES, OTHER_CATEGORY].map((c) => ({ id: c.id, label: { en: c.label, de: c.labelDe } })),
    qualityRules: Object.entries(QUALITY_RULES).map(([id, label]) => ({ id, label })),
    claimAliases,
  };
}

export function overview(a: Analytics, events: RegisterEvent[], syncedAt: string): OverviewStats {
  const roles: Record<Role, number> = { verifier: 0, issuer: 0, both: 0, none: 0 };
  for (const rp of a.rps) roles[rolesOf(rp)]++;
  const requested = a.familiesByDemand().filter((f) => f.requestedBy.size > 0);

  const byCategory = new Map(CATEGORY_IDS.map((id) => [id, new Set<string>()]));
  for (const u of a.uses) for (const c of u.use.categories) byCategory.get(c)!.add(u.rp.id);

  const created = a.uses.map((u) => u.use.createdAt).sort();
  const perWeek = tally(created.map(weekOf));
  const weekEnds = (w: string) => new Date(Date.parse(w) + 7 * DAY).toISOString();
  const weekAgo = new Date(Date.parse(syncedAt) - 7 * DAY).toISOString();

  return {
    parties: a.rps.length,
    roles,
    publicParties: a.rps.filter((r) => r.isPublic).length,
    uses: a.uses.length,
    usesLast7Days: created.filter((c) => c > weekAgo).length,
    credentialKinds: a.families.size,
    requested: requested.map(familyCount),
    topFields: requested[0] ? a.claimStats(requested[0].family.id).slice(0, 10).map(fieldCountOf) : [],
    categories: [...byCategory]
      .map(([id, rps]) => ({ id, parties: rps.size }))
      .filter((c) => c.parties > 0)
      .sort((x, y) => y.parties - x.parties),
    // The week of the register state is still running, so its number is not final.
    weeks: created.length ? weeksBetween(created[0]!, syncedAt).map((week) => ({ week, uses: perWeek.get(week) ?? 0, partial: weekEnds(week) > syncedAt })) : [],
    // What a comparison of states found has happened, also when the log published it after the hub's own time.
    latestEvents: events.filter((e) => e.source === 'snapshot' || e.at <= syncedAt).slice(0, 12).map(eventView),
    totalEvents: events.length,
  };
}

export function credentials(a: Analytics): CredentialsStats {
  return {
    verifiers: a.rps.filter((r) => r.roles.verifier).length,
    families: a.familiesByDemand().map((f) => ({
      ...familyCount(f),
      formats: [...new Set([...f.types.values()].flatMap((t) => [...t.formats]))],
      types: f.types.size,
      topFields: a.claimStats(f.family.id).slice(0, 6).map((c) => c.key),
      issuers: partyList(a, f.providedBy),
    })),
  };
}

export function credential(a: Analytics, id: string): CredentialStats | undefined {
  const stats = a.families.get(id);
  if (!stats) return undefined;
  const uses = a.usesOfFamily(id);
  // Parties, not uses, so that a party that registered the same request several times counts once.
  const together = new Map<string, Set<string>>();
  for (const u of uses) {
    for (const f of u.families) {
      if (!together.has(f)) together.set(f, new Set());
      together.get(f)!.add(u.rp.id);
    }
  }
  return {
    ...familyCount(stats),
    types: [...stats.types].map(([type, s]) => ({ type, formats: [...s.formats], requested: s.requested, provided: s.provided })),
    issuers: partyList(a, stats.providedBy),
    fields: a.claimStats(id).map(fieldCountOf),
    together: a
      .familiesByDemand()
      .filter((f) => f.family.id !== id && together.has(f.family.id))
      .map((f) => ({ id: f.family.id, parties: together.get(f.family.id)!.size })),
    purposes: CATEGORY_IDS.map((category) => ({ category, uses: uses.filter((u) => u.use.categories.includes(category)) }))
      .filter((x) => x.uses.length > 0)
      .sort((x, y) => y.uses.length - x.uses.length)
      .map((x) => ({ category: x.category, uses: pageOf(x.uses, { offset: 0, limit: PURPOSE_USES }, useRefView) })),
  };
}

function median(values: number[]): MedianOf {
  const v = [...values].sort((x, y) => x - y);
  const mid = Math.floor(v.length / 2);
  return { median: v.length === 0 ? 0 : v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2, uses: v.length };
}

/** Per column, how many of the parties behind the uses ask for the field. */
function columnCounts(uses: UseRef[], columns: ClaimStats[]): number[] {
  return columns.map((c) => {
    const rps = new Set<string>();
    for (const u of uses) if (u.claims.has(c.key)) rps.add(u.rp.id);
    return rps.size;
  });
}

export function fields(a: Analytics, familyParam?: string): FieldsStats {
  const family = familyOr(a, familyParam);
  const claims = a.claimStats(family);
  const uses = a.usesOfFamily(family);
  const columns = claims.slice(0, COLUMNS);

  // How many fields each intended use asks for, across all its credentials.
  const withFields = a.uses.filter((u) => u.size > 0);
  const sorted = [...withFields].sort((x, y) => x.size - y.size);
  const max = sorted.at(-1)?.size ?? 0;
  const perSize = tally(withFields.map((u) => u.size));

  // Every field a party asks for counts, also with another credential.
  const askers = new Map([...partiesOf(uses)].map((id) => [id, new Set<string>()]));
  for (const u of a.uses) {
    const keys = askers.get(u.rp.id);
    if (keys) for (const k of u.claims) keys.add(k);
  }
  const parties = [...askers].sort((x, y) => y[1].size - x[1].size);

  const group = (list: UseRef[]) => ({ parties: partiesOf(list).size, counts: columnCounts(list, columns) });
  return {
    family,
    families: askedFamilies(a),
    sizes: {
      all: median(withFields.map((u) => u.size)),
      public: median(withFields.filter((u) => u.rp.isPublic).map((u) => u.size)),
      private: median(withFields.filter((u) => !u.rp.isPublic).map((u) => u.size)),
      max,
      ageOnly: withFields.filter((u) => [...u.claims].every(isAgeCheck)).length,
    },
    histogram: Array.from({ length: max }, (_, i) => perSize.get(i + 1) ?? 0),
    fields: claims.map(fieldCountOf),
    askers: askers.size,
    columns: columns.map((c) => c.key),
    parties: {
      total: parties.length,
      items: parties.slice(0, FIELD_PARTIES).map(([id, keys]) => ({ ...partyRef(a.rp(id)!), asks: columns.flatMap((c, i) => (keys.has(c.key) ? [i] : [])) })),
    },
    byCategory: CATEGORY_IDS.map((category) => ({ category, ...group(uses.filter((u) => u.use.categories.includes(category))) }))
      .filter((g) => g.parties > 0)
      .sort((x, y) => y.parties - x.parties),
    bySector: (['public', 'private'] as const)
      .map((sector) => ({ sector, ...group(uses.filter((u) => u.rp.isPublic === (sector === 'public'))) }))
      .filter((g) => g.parties > 0),
    smallest: sorted.slice(0, 8).map(useRefView),
    largest: sorted
      .slice(-8)
      .reverse()
      .map((u) => ({ party: partyRef(u.rp), purpose: u.use.purpose, size: u.size })),
  };
}

/** Undefined when no intended use asks for the field. */
export function field(a: Analytics, key: string): FieldStats | undefined {
  const uses = a.usesOfClaim(key);
  if (uses.length === 0) return undefined;
  const family = key.slice(0, key.indexOf('|'));
  const parties = partiesOf(uses);
  const path = key.slice(family.length + 1);
  const hasWhole = Object.keys(lookup(CLAIM_PARENTS, family) ?? {}).some((p) => path.startsWith(`${p}/`));
  return {
    key,
    family,
    parties: parties.size,
    familyParties: partiesOf(a.usesOfFamily(family)).size,
    viaWhole: hasWhole ? partiesOf(uses.filter((u) => !u.registered.has(key))).size : 0,
    together: a.alsoRequested(key).slice(0, TOGETHER).map((x) => ({ key: x.key, parties: x.count })),
    uses: pageOf(uses, { offset: 0, limit: FIELD_USES }, useRefView),
  };
}

export function combinations(a: Analytics, familyParam?: string): CombinationsStats {
  const family = familyOr(a, familyParam);

  // Intended uses that name more than one credential, by the set they name.
  const combos = new Map<string, { id: string; families: string[]; uses: number; parties: Set<string> }>();
  for (const u of a.uses) {
    if (u.families.size < 2) continue;
    const id = a.comboOf(u);
    let c = combos.get(id);
    if (!c) combos.set(id, (c = { id, families: [...u.families].sort(), uses: 0, parties: new Set() }));
    c.uses++;
    c.parties.add(u.rp.id);
  }

  // Pairs of fields of the family, by how many parties ask for both in one intended use. Only pairs
  // that occur are counted, and the uses of a party follow each other, so its last pair is remembered.
  const all = a.claimStats(family);
  const position = new Map(all.map((c, i) => [c.key, i]));
  const together = new Map<number, { parties: number; last: string }>();
  for (const u of a.usesOfFamily(family)) {
    const at = [...u.claims].flatMap((k) => position.get(k) ?? []).sort((x, y) => x - y);
    for (let i = 0; i < at.length; i++) {
      for (let j = i + 1; j < at.length; j++) {
        const pair = at[i]! * all.length + at[j]!;
        const n = together.get(pair);
        if (!n) together.set(pair, { parties: 1, last: u.rp.id });
        else if (n.last !== u.rp.id) n.parties++, (n.last = u.rp.id);
      }
    }
  }
  const both = (i: number, j: number) => (i === j ? all[i]!.rps.size : (together.get(Math.min(i, j) * all.length + Math.max(i, j))?.parties ?? 0));
  const pairs = [...together]
    .sort(([p, x], [q, y]) => y.parties - x.parties || p - q)
    .slice(0, COMBINATION_PAIRS)
    .map(([pair, { parties }]) => {
      const x = all[Math.floor(pair / all.length)]!;
      const y = all[pair % all.length]!;
      return { x: x.key, y: y.key, parties, ofX: x.rps.size, ofY: y.rps.size };
    });

  const top = all.slice(0, COMBINATION_FIELDS);
  return {
    family,
    families: askedFamilies(a),
    usesWithCredential: a.uses.filter((u) => u.families.size > 0).length,
    usesWithOne: a.uses.filter((u) => u.families.size === 1).length,
    combos: [...combos.values()].map((c) => ({ ...c, parties: c.parties.size })).sort((x, y) => y.parties - x.parties || y.uses - x.uses),
    fields: top.map(fieldCountOf),
    matrix: top.map((_, i) => top.map((_, j) => both(i, j))),
    pairs,
  };
}

/** Every month from `from` to `to`, both as YYYY-MM. */
function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number) as [number, number];
  while (out.length < EXPIRY_MONTHS && `${y}-${String(m).padStart(2, '0')}` <= to) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    if (++m > 12) (m = 1), y++;
  }
  return out;
}

/** Who issues and who asks for which credential; the reader lays it out. */
function graphOf(a: Analytics): EcosystemStats['graph'] {
  // Credentials nobody asks for come first, as no line leads on from them, then the others by demand.
  const used = a.familiesByDemand().filter((f) => f.requestedBy.size + f.providedBy.size > 0);
  const families = [...used.filter((f) => f.requestedBy.size === 0), ...used.filter((f) => f.requestedBy.size > 0)];
  const edges = families.flatMap((f) => [
    ...[...f.providedBy].map((id) => ({ id, family: f.family.id, kind: 'issues' as const })),
    ...[...f.requestedBy].map((id) => ({ id, family: f.family.id, kind: 'asks' as const })),
  ]);
  const connections = tally(edges.map((e) => e.id));
  const linked = a.rps.filter((rp) => connections.has(rp.id));
  const kept = new Set([...linked].sort((x, y) => connections.get(y.id)! - connections.get(x.id)!).slice(0, GRAPH_PARTIES));
  const parties = linked.filter((rp) => kept.has(rp));
  const position = new Map(parties.map((rp, i) => [rp.id, i]));
  // Those with a use that names no credential first: when the list is cut, the rest are all in the search for role=none.
  const unlinked = a.rps.filter((rp) => !connections.has(rp.id));
  const [asking, idle] = [unlinked.filter((rp) => rolesOf(rp) !== 'none'), unlinked.filter((rp) => rolesOf(rp) === 'none')];
  return {
    parties: parties.map(partyRef),
    edges: edges.filter((e) => position.has(e.id)).map((e) => ({ party: position.get(e.id)!, family: e.family, kind: e.kind })),
    hidden: linked.length - parties.length,
    unlinked: partyList(a, [...asking, ...idle].map((rp) => rp.id)),
  };
}

export function ecosystem(a: Analytics, syncedAt: string): EcosystemStats {
  const certs = a.rps.flatMap((rp) => rp.certificates.map((c) => ({ rp, c })));
  const valid = certs.filter(({ c }) => c.status === 'valid');
  const revoked = certs.filter(({ c }) => revokedBy(c, syncedAt));
  // A certificate without an end of validity never expires.
  const ends = valid.map(({ c }) => c.validUntil).filter(Boolean).sort();
  const perMonth = tally(ends.map((e) => e.slice(0, 7)));
  const soon = new Date(Date.parse(syncedAt) + 90 * DAY).toISOString();
  const expiring = valid
    .filter(({ c }) => c.validUntil && c.validUntil <= soon)
    .sort((x, y) => (x.c.validUntil < y.c.validUntil ? -1 : x.c.validUntil > y.c.validUntil ? 1 : 0));

  return {
    families: a.familiesByDemand().map((f) => ({ ...familyCount(f), issuers: partyList(a, f.providedBy), askers: partyList(a, f.requestedBy) })),
    graph: graphOf(a),
    authorities: mostFirst(tally(a.rps.map((rp) => rp.authority?.name || null))).map(([name, parties]) => ({ name, parties })),
    roles: (['verifier', 'both', 'issuer', 'none'] as const).map((role) => {
      const rps = a.rps.filter((rp) => rolesOf(rp) === role);
      const isPublic = rps.filter((rp) => rp.isPublic).length;
      return { role, public: isPublic, private: rps.length - isPublic };
    }),
    mismatched: a.rps.filter((rp) => rp.entitlements.some((e) => /EAA_Provider|PID_Provider/.test(e)) !== rp.roles.issuer).length,
    certificates: {
      kinds: ['registration_certificate', 'access_certificate'].map((kind) => ({
        kind,
        total: certs.filter(({ c }) => c.kind === kind).length,
        valid: valid.filter(({ c }) => c.kind === kind).length,
        revoked: revoked.filter(({ c }) => c.kind === kind).length,
      })),
      revoked: revoked.length,
      unspecified: revoked.filter(({ c }) => !c.reason || c.reason === 'unspecified').length,
      reasons: mostFirst(tally(revoked.map(({ c }) => c.reason ?? '–'))).map(([reason, certificates]) => ({ reason, certificates })),
      expiry: ends.length ? monthsBetween(syncedAt.slice(0, 7), ends.at(-1)!.slice(0, 7)).map((month) => ({ month, certificates: perMonth.get(month) ?? 0 })) : [],
      firstExpiry: ends[0] ?? null,
      expiring: { total: expiring.length, items: expiring.slice(0, EXPIRING).map(({ rp, c }) => ({ party: partyRef(rp), kind: c.kind, validUntil: c.validUntil })) },
    },
  };
}

import type { Parties } from './adapter';
import type { Role } from './contract';
import { childrenOf, expandClaims, fieldCount } from './fields';
import type { Family, IntendedUse, RelyingParty } from './types';

export interface UseRef {
  rp: RelyingParty;
  use: IntendedUse;
  families: Set<string>;
  /** The fields the request reaches: whole objects such as `address` are replaced by their sub-fields. */
  claims: Set<string>;
  /** The fields exactly as registered, whole objects included. */
  registered: Set<string>;
  /** How many fields the request counts as; several age thresholds count once. */
  size: number;
}

export interface ClaimStats {
  key: string;
  path: string;
  uses: number;
  rps: Set<string>;
  /** Parties that reach the field only by asking for the whole object above it. */
  viaWhole: Set<string>;
}

export interface FamilyStats {
  family: Family;
  requestedBy: Set<string>;
  uses: number;
  providedBy: Set<string>;
  types: Map<string, { formats: Set<string>; requested: number; provided: number }>;
}

/** Alphabetical, the same on every machine. */
export const compareText = new Intl.Collator('en').compare;

/** Everything the resources compute from the register, computed once. */
export class Analytics {
  readonly rps: RelyingParty[];
  readonly uses: UseRef[];
  readonly families = new Map<string, FamilyStats>();
  private readonly rpById: Map<string, RelyingParty>;

  private readonly byFamily = new Map<string, UseRef[]>();
  private readonly claims = new Map<string, ClaimStats[]>();
  private demand?: FamilyStats[];

  constructor(register: Parties) {
    this.rps = register.rps;
    this.rpById = new Map(this.rps.map((r) => [r.id, r]));
    for (const family of register.families) {
      this.families.set(family.id, { family, requestedBy: new Set(), uses: 0, providedBy: new Set(), types: new Map() });
    }
    const typeEntry = (s: FamilyStats, type: string) => {
      let t = s.types.get(type);
      if (!t) s.types.set(type, (t = { formats: new Set(), requested: 0, provided: 0 }));
      return t;
    };
    this.uses = this.rps.flatMap((rp) =>
      rp.uses.map((use) => {
        const families = new Set(use.credentials.map((c) => c.family));
        const registered = new Set(use.credentials.flatMap((c) => c.claims.map((cl) => cl.key)));
        const claims = expandClaims(registered);
        for (const f of families) {
          const s = this.families.get(f)!;
          s.uses++;
          s.requestedBy.add(rp.id);
        }
        for (const c of use.credentials) {
          const t = typeEntry(this.families.get(c.family)!, c.type);
          t.formats.add(c.format);
          t.requested++;
        }
        return { rp, use, families, claims, registered, size: fieldCount(claims) };
      }),
    );
    for (const u of this.uses) {
      for (const f of u.families) {
        const list = this.byFamily.get(f);
        if (list) list.push(u);
        else this.byFamily.set(f, [u]);
      }
    }
    for (const rp of this.rps) {
      for (const a of rp.provides) {
        const s = this.families.get(a.family)!;
        s.providedBy.add(rp.id);
        const t = typeEntry(s, a.type);
        t.formats.add(a.format);
        t.provided++;
      }
    }
  }

  rp(id: string): RelyingParty | undefined {
    return this.rpById.get(id);
  }

  /** The family's name; a language without one has the English name. */
  familyLabel(id: string, lang: 'en' | 'de'): string {
    const f = this.families.get(id)?.family;
    if (!f) return id;
    return (lang === 'de' && f.labelDe) || f.label;
  }

  /** Families ordered by how many parties request them, then by issuers. */
  familiesByDemand(): FamilyStats[] {
    this.demand ??= [...this.families.values()].sort(
      (a, b) => b.requestedBy.size - a.requestedBy.size || b.uses - a.uses || b.providedBy.size - a.providedBy.size,
    );
    return this.demand;
  }

  usesOfFamily(family: string): UseRef[] {
    return this.byFamily.get(family) ?? [];
  }

  /** Uses that reach the field; for a whole-object key such as `pid|address`, the uses that registered it as such. */
  usesOfClaim(key: string): UseRef[] {
    return this.uses.filter((u) => this.reaches(u, key));
  }

  /** Whether an intended use asks for the field, directly or with the whole entry that holds it. */
  reaches(u: UseRef, key: string): boolean {
    return (childrenOf(key) ? u.registered : u.claims).has(key);
  }

  /** The set of credentials an intended use names, as one key. */
  comboOf(u: UseRef): string {
    return [...u.families].sort().join(' ');
  }

  /** Per field of a family: in how many intended uses and by how many parties it is requested. */
  claimStats(family: string): ClaimStats[] {
    const known = this.claims.get(family);
    if (known) return known;
    const stats = new Map<string, ClaimStats & { direct: Set<string> }>();
    for (const u of this.usesOfFamily(family)) {
      for (const key of u.claims) {
        if (!key.startsWith(`${family}|`)) continue;
        let s = stats.get(key);
        if (!s) stats.set(key, (s = { key, path: key.slice(family.length + 1), uses: 0, rps: new Set(), viaWhole: new Set(), direct: new Set() }));
        s.uses++;
        s.rps.add(u.rp.id);
        if (u.registered.has(key)) s.direct.add(u.rp.id);
      }
    }
    for (const s of stats.values()) for (const id of s.rps) if (!s.direct.has(id)) s.viaWhole.add(id);
    const out = [...stats.values()].sort((a, b) => b.rps.size - a.rps.size || b.uses - a.uses || compareText(a.path, b.path));
    // Only for families of the register, so that a reader cannot fill the memory with made-up names.
    if (this.families.has(family)) this.claims.set(family, out);
    return out;
  }

  /** For the parties that request `key`: how many of them ask for each other field in the same intended use. */
  alsoRequested(key: string): { key: string; count: number }[] {
    const parts = childrenOf(key);
    const parties = new Map<string, Set<string>>();
    for (const u of this.usesOfClaim(key)) {
      for (const k of u.claims) {
        if (k === key || parts?.includes(k)) continue;
        let set = parties.get(k);
        if (!set) parties.set(k, (set = new Set()));
        set.add(u.rp.id);
      }
    }
    return [...parties.entries()]
      .map(([k, set]) => ({ key: k, count: set.size }))
      .sort((a, b) => b.count - a.count || compareText(a.key, b.key));
  }
}

export function rolesOf(rp: RelyingParty): Role {
  if (rp.roles.issuer && rp.roles.verifier) return 'both';
  if (rp.roles.verifier) return 'verifier';
  if (rp.roles.issuer) return 'issuer';
  return 'none';
}

/** ISO week start (Monday) for a timestamp, as YYYY-MM-DD. */
export function weekOf(iso: string): string {
  const d = new Date(iso);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

export function weeksBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(weekOf(from));
  const end = new Date(weekOf(to));
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 7);
  }
  return out;
}

import { childrenOf, expandClaims, fieldCount, fieldLabel } from './fields.ts';
import type { Family, IntendedUse, Register, RelyingParty } from './types.ts';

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

/** Everything the pages compute from the register, computed once. */
export class Analytics {
  readonly rps: RelyingParty[];
  readonly uses: UseRef[];
  readonly families = new Map<string, FamilyStats>();
  private readonly rpById: Map<string, RelyingParty>;

  readonly register: Register;
  /** Language for labels; set by the viewer before each render. */
  lang: 'en' | 'de' = 'en';

  constructor(register: Register) {
    this.register = register;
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

  familyLabel(id: string, lang: 'en' | 'de' = this.lang): string {
    const f = this.families.get(id)?.family;
    if (!f) return id;
    return (lang === 'de' && f.labelDe) || f.label;
  }

  familyDescription(id: string, lang: 'en' | 'de' = this.lang): string | undefined {
    const f = this.families.get(id)?.family;
    return (lang === 'de' && f?.descriptionDe) || f?.description;
  }

  /** Families ordered by how many parties request them, then by issuers. */
  familiesByDemand(): FamilyStats[] {
    return [...this.families.values()].sort(
      (a, b) => b.requestedBy.size - a.requestedBy.size || b.uses - a.uses || b.providedBy.size - a.providedBy.size,
    );
  }

  usesOfFamily(family: string): UseRef[] {
    return this.uses.filter((u) => u.families.has(family));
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
    return [...stats.values()].sort((a, b) => b.rps.size - a.rps.size || b.uses - a.uses || a.path.localeCompare(b.path));
  }

  /**
   * Parties with at least one intended use that names all of the given credentials or fields.
   * Counting parties, not uses, keeps a party that registered the same request several times from weighing more.
   */
  partiesWith(keys: string[], kind: 'family' | 'claim', among: UseRef[] = this.uses): Set<string> {
    const out = new Set<string>();
    for (const u of among) {
      const set = kind === 'family' ? u.families : u.claims;
      if (keys.every((k) => set.has(k))) out.add(u.rp.id);
    }
    return out;
  }

  /** For the parties that request `key`: how many of them ask for each other field in the same intended use. */
  alsoRequested(key: string): { key: string; count: number; share: number }[] {
    const base = new Set(this.usesOfClaim(key).map((u) => u.rp.id));
    const parties = new Map<string, Set<string>>();
    for (const u of this.usesOfClaim(key)) {
      for (const k of u.claims) {
        if (k === key || childrenOf(key)?.includes(k)) continue;
        let set = parties.get(k);
        if (!set) parties.set(k, (set = new Set()));
        set.add(u.rp.id);
      }
    }
    return [...parties.entries()]
      .map(([k, set]) => ({ key: k, count: set.size, share: set.size / base.size }))
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  }

  /** A plain name for the field in the current language; fields without one keep their registered path. */
  claimLabel(key: string, lang: 'en' | 'de' = this.lang): string {
    return fieldLabel(key, lang);
  }

  /** The field's path as registered, after the mapping of spellings. */
  claimPath(key: string): string {
    return key.slice(key.indexOf('|') + 1);
  }

  claimFamily(key: string): string {
    return key.slice(0, key.indexOf('|'));
  }
}

export function rolesOf(rp: RelyingParty): 'both' | 'verifier' | 'issuer' | 'none' {
  if (rp.roles.issuer && rp.roles.verifier) return 'both';
  if (rp.roles.verifier) return 'verifier';
  if (rp.roles.issuer) return 'issuer';
  return 'none';
}

export const ROLE_LABELS: Record<ReturnType<typeof rolesOf>, { en: string; de: string }> = {
  verifier: { en: 'Requests credentials only', de: 'Fragt nur Nachweise an' },
  issuer: { en: 'Issues attestations only', de: 'Stellt nur Nachweise aus' },
  both: { en: 'Requests and issues', de: 'Fragt an und stellt aus' },
  none: { en: 'Nothing declared', de: 'Nichts angegeben' },
};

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

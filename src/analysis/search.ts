import MiniSearch from 'minisearch';
import { type Analytics, rolesOf } from './analytics';
import { eventMonths, findingRules, partiesChangedIn, partiesWithFinding } from './changes';
import type { Page, SearchFilters, SearchHit, SearchOptions } from './contract';
import { CLAIM_PARENTS, fieldLabel } from './fields';
import type { IntendedUse, QualityIssue, RegisterEvent, RelyingParty } from './types';
import { type Paging, familyCount, pageOf, useView } from './views';

/** Groups of intended uses on a result, and other purposes named for one group. */
const GROUPS = 3;
const OTHER_PURPOSES = 20;

interface Doc {
  id: string;
  name: string;
  legalNames: string;
  description: string;
  purposes: string;
  credentials: string;
  fields: string;
  authority: string;
}

const wordsOf = (s: string): string[] => s.split(/[\s\-/:.,;()_|"'„“]+/u).filter(Boolean);

function indexFor(a: Analytics): MiniSearch<Doc> {
  const index = new MiniSearch<Doc>({
    fields: ['name', 'legalNames', 'description', 'purposes', 'credentials', 'fields', 'authority'],
    searchOptions: { boost: { name: 3, legalNames: 2, credentials: 1.5 }, prefix: true, fuzzy: 0.2, combineWith: 'AND' },
    tokenize: wordsOf,
  });
  index.addAll(
    a.rps.map((rp) => ({
      id: rp.id,
      name: rp.name,
      legalNames: rp.legalNames.join(' '),
      description: [rp.description.en, rp.description.de].join(' '),
      purposes: rp.uses.map((u) => [u.purpose.en, u.purpose.de].join(' ')).join(' '),
      // Both languages, so "Führerschein" and "driving licence" find the same credential.
      credentials: [...rp.uses.flatMap((u) => u.credentials), ...rp.provides]
        .map((c) => `${a.familyLabel(c.family, 'en')} ${a.familyLabel(c.family, 'de')} ${c.type}`)
        .join(' '),
      // Registered paths and the plain names in both languages, so "Postleitzahl" finds address/postal_code.
      fields: rp.uses
        .flatMap((u) => u.credentials.flatMap((c) => c.claims.map((cl) => `${cl.path} ${fieldLabel(cl.key, 'en')} ${fieldLabel(cl.key, 'de')}`)))
        .join(' '),
      authority: rp.authority?.name ?? '',
    })),
  );
  return index;
}

/** An intended use meets the filters that are about one use: "Asks for" and "Purpose". The fields and the combination are checked with them where they are set. */
function useMatches(u: IntendedUse, p: SearchFilters): boolean {
  return (!p.asks || u.credentials.some((c) => c.family === p.asks)) && (!p.category || u.categories.includes(p.category));
}

const ROLES = ['verifier', 'issuer', 'both', 'none', 'verifier-only', 'issuer-only'];

function matchesFilters(rp: RelyingParty, p: SearchFilters): boolean {
  const role = rolesOf(rp);
  if (p.role && !ROLES.includes(p.role)) return false;
  if (p.role === 'verifier' && !rp.roles.verifier) return false;
  if (p.role === 'issuer' && !rp.roles.issuer) return false;
  if (p.role === 'both' || p.role === 'none') if (role !== p.role) return false;
  if (p.role === 'verifier-only' && role !== 'verifier') return false;
  if (p.role === 'issuer-only' && role !== 'issuer') return false;
  if (p.sector && p.sector !== (rp.isPublic ? 'public' : 'private')) return false;
  if (p.authority && rp.authority?.name !== p.authority) return false;
  if (p.family && !rp.uses.some((u) => u.credentials.some((c) => c.family === p.family)) && !rp.provides.some((x) => x.family === p.family)) return false;
  if (p.issues && !rp.provides.some((x) => x.family === p.issues)) return false;
  // "Asks for" and "Purpose" together must meet in one intended use, as the result cards show it.
  if ((p.asks || p.category) && !rp.uses.some((u) => useMatches(u, p))) return false;
  return true;
}

/** What the search needs of the parties, kept for as long as they stay the same. */
export class SearchIndex {
  private index?: MiniSearch<Doc>;
  /** Lower-case text of an intended use, to see which uses a search term is in. */
  private readonly texts = new Map<IntendedUse, string>();

  constructor(readonly a: Analytics) {}

  /** Builds the index, which the first search with a term would otherwise wait for. */
  warm(): MiniSearch<Doc> {
    return (this.index ??= indexFor(this.a));
  }

  /** Ids of the parties a text finds, best match first. A repeated word is looked up once and counts as often as it is there. */
  find(q: string): string[] {
    const times = new Map<string, number>();
    for (const w of wordsOf(q.toLowerCase())) times.set(w, (times.get(w) ?? 0) + 1);
    return this.warm()
      .search([...times.keys()].join(' '), { boostTerm: (w) => times.get(w) ?? 1 })
      .map((r) => r.id as string);
  }

  textOf(u: IntendedUse): string {
    let text = this.texts.get(u);
    if (text === undefined) {
      const { a } = this;
      text = JSON.stringify([
        u.purpose,
        u.credentials.map((c) => [c.type, a.familyLabel(c.family, 'en'), a.familyLabel(c.family, 'de'), c.claims.map((cl) => [cl.path, fieldLabel(cl.key, 'en'), fieldLabel(cl.key, 'de')])]),
      ]).toLowerCase();
      this.texts.set(u, text);
    }
    return text;
  }
}

/** A party the search finds, with the intended uses that meet the filters. */
export interface Match {
  rp: RelyingParty;
  uses: IntendedUse[];
}

/** The search over one register state. */
export class RegisterSearch {
  private readonly a: Analytics;

  constructor(
    private readonly index: SearchIndex,
    private readonly events: RegisterEvent[],
    private readonly issues: QualityIssue[],
  ) {
    this.a = index.a;
  }

  search(p: SearchFilters, paging: Paging): Page<SearchHit> {
    const { parties, q, requestUses } = this.find(p);
    return pageOf(parties, paging, (rp) => this.hit(rp, p, q, requestUses));
  }

  /** All matches with all their uses. A text that is only in what the party says about itself leaves all of them. */
  matches(p: SearchFilters): Match[] {
    const { parties, q, requestUses } = this.find(p);
    return parties.map((rp) => {
      const { uses, shown } = this.usesOf(rp, p, q, requestUses);
      return { rp, uses: shown.length ? shown : uses };
    });
  }

  private find(p: SearchFilters): { parties: RelyingParty[]; q: string; requestUses?: Set<IntendedUse> } {
    const { a } = this;
    const q = (p.q ?? '').trim();
    const ids = q ? this.index.find(q) : a.rps.map((r) => r.id);
    const changed = p.changed ? partiesChangedIn(this.events, p.changed, (id) => !!a.rp(id)) : undefined;
    const finding = p.finding ? partiesWithFinding(this.issues, p.finding) : undefined;
    // The intended uses that ask for the given fields and combination, all in one use.
    const fields = [p.field, p.with].filter((k): k is string => Boolean(k));
    const requestUses =
      fields.length || p.combo
        ? new Set(a.uses.filter((u) => fields.every((k) => a.reaches(u, k)) && (!p.combo || a.comboOf(u) === p.combo)).map((u) => u.use))
        : undefined;
    const parties = ids
      .map((id) => a.rp(id)!)
      .filter(
        (rp) =>
          matchesFilters(rp, p) &&
          (!changed || changed.has(rp.id)) &&
          (!finding || finding.has(rp.id)) &&
          (!requestUses || rp.uses.some((u) => requestUses.has(u) && useMatches(u, p))),
      );
    return { parties, q, requestUses };
  }

  /** `uses` meet the filters; `shown` are those of them that a word of the text is in. */
  private usesOf(rp: RelyingParty, p: SearchFilters, q: string, requestUses?: Set<IntendedUse>): { uses: IntendedUse[]; shown: IntendedUse[] } {
    const terms = q.toLowerCase().split(/\s+/).filter((t) => t.length > 1);
    const uses = rp.uses.filter(
      (u) =>
        (!p.family || u.credentials.some((c) => c.family === p.family)) &&
        (!p.asks || u.credentials.some((c) => c.family === p.asks)) &&
        (!p.category || u.categories.includes(p.category)) &&
        (!requestUses || requestUses.has(u)),
    );
    return { uses, shown: terms.length ? uses.filter((u) => terms.some((t) => this.index.textOf(u).includes(t))) : uses };
  }

  private hit(rp: RelyingParty, p: SearchFilters, q: string, requestUses?: Set<IntendedUse>): SearchHit {
    const { uses, shown } = this.usesOf(rp, p, q, requestUses);
    // Uses that ask for exactly the same credentials and fields are shown once.
    const bySignature = new Map<string, IntendedUse[]>();
    for (const u of shown) {
      const sig = u.credentials.map((c) => `${c.family} ${c.claims.map((cl) => cl.key).sort().join(',')}`).sort().join(' | ');
      const same = bySignature.get(sig);
      if (same) same.push(u);
      else bySignature.set(sig, [u]);
    }
    const groups = [...bySignature.values()];
    return {
      id: rp.id,
      name: rp.name,
      role: rolesOf(rp),
      isPublic: rp.isPublic,
      description: rp.description,
      issues: [...new Set(rp.provides.map((x) => x.family))],
      totalUses: rp.uses.length,
      groups: groups.slice(0, GROUPS).map((g) => ({ use: useView(rp, g[0]!), size: g.length, otherPurposes: g.slice(1, 1 + OTHER_PURPOSES).map((u) => u.purpose) })),
      more: groups.length > GROUPS || uses.length > shown.length,
    };
  }

  options(): SearchOptions {
    const { a } = this;
    // Every field some intended use asks for, whole entries included.
    const fields = new Set<string>();
    for (const f of a.familiesByDemand()) {
      if (f.requestedBy.size === 0) continue;
      for (const s of a.claimStats(f.family.id)) fields.add(s.key);
      for (const whole of Object.keys(CLAIM_PARENTS[f.family.id] ?? {})) {
        const key = `${f.family.id}|${whole}`;
        if (a.usesOfClaim(key).length) fields.add(key);
      }
    }
    // The sets of two or more credentials that some intended use names together.
    const combos = new Map(a.uses.filter((u) => u.families.size > 1).map((u) => [a.comboOf(u), [...u.families].sort()]));
    return {
      families: a.familiesByDemand().map(familyCount),
      authorities: [...new Set(a.rps.map((r) => r.authority?.name).filter((n): n is string => Boolean(n)))].sort(),
      months: eventMonths(this.events),
      findings: findingRules(this.issues),
      fields: [...fields],
      combos: [...combos].map(([id, families]) => ({ id, families })),
    };
  }
}

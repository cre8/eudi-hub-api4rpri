import type { SubscriptionFilter } from './api.ts';

/** A credential with all its technical names, of which a subscription needs every one. */
export interface Choice {
  id: string;
  types: string[];
}

/** What the form holds about the credentials: those with a plain name are ticked, others are typed, one per line. */
export interface Chosen {
  ids: string[];
  others: string;
}

/** Splits technical names into credentials that are meant as a whole, and the rest. */
export function chosenOf(types: readonly string[], choices: readonly Choice[]): Chosen {
  const left = new Set(types.map((t) => t.trim()).filter(Boolean));
  const ids: string[] = [];
  for (const c of choices) {
    if (!c.types.length || !c.types.every((t) => left.has(t))) continue;
    ids.push(c.id);
    for (const t of c.types) left.delete(t);
  }
  return { ids, others: [...left].join('\n') };
}

/** The filter as the service takes it. Empty when nothing is chosen. */
export function filterOf(identifier: string, { ids, others }: Chosen, choices: readonly Choice[]): SubscriptionFilter {
  const types = new Set([...choices.filter((c) => ids.includes(c.id)).flatMap((c) => c.types), ...others.split('\n').map((t) => t.trim()).filter(Boolean)]);
  const id = identifier.trim();
  return { ...(id ? { identifier: id } : {}), ...(types.size ? { credentialMeta: [...types] } : {}) };
}

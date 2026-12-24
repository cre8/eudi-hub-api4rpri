import type { SearchFilters } from './contract.ts';

/** The version of the contract this site reads. The mirror must have it before the site is deployed. */
export const API_VERSION = 1;
/** The additions to it that this site needs: the mirror must have at least this revision. */
export const API_REVISION = 2;

/** The parameters of /x/search, all of them: the compiler complains when the contract has another one. */
export const SEARCH_FILTERS = Object.keys({
  q: true,
  role: true,
  sector: true,
  authority: true,
  family: true,
  asks: true,
  issues: true,
  category: true,
  changed: true,
  finding: true,
  field: true,
  with: true,
  combo: true,
} satisfies Record<keyof SearchFilters, true>) as (keyof SearchFilters)[];

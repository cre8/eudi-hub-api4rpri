import { API_REVISION, API_VERSION, SEARCH_FILTERS } from './api-common.ts';
import type {
  Answer,
  Changes,
  CombinationsStats,
  CredentialStats,
  CredentialsStats,
  EcosystemStats,
  FieldStats,
  FieldsStats,
  Finding,
  OverviewStats,
  Page,
  Party,
  Quality,
  SearchFilters,
  SearchHit,
  SearchOptions,
  UseView,
  Vocabulary,
} from './contract.ts';

/** Vite puts the path the site is served from here; the tests run without Vite. */
const ROOT = `${import.meta.env?.BASE_URL ?? '/'}api/`;
/** So long an answer is used again: a language switch or the back button needs no request. */
const KEEP_MS = 60_000;
/** Typing in the search makes many answers, and nobody goes back to all of them. */
const KEEP_MAX = 100;
const TIMEOUT_MS = 20_000;
/** With every new version the service restarts, and for some seconds only the proxy before it answers. */
export const RETRY = {
  delaysMs: [1000, 3000, 5000],
  /** The proxy can still pass a request on to the service that has just gone, where it hangs. Without any answer for so long it is sent again, once. */
  lateMs: 6000,
};

/** An answer that did not come, or not in a usable form. */
export class ApiError extends Error {
  /** The HTTP status; 0 when no answer arrived at all. */
  readonly status: number;
  constructor(status: number, message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'ApiError';
    this.status = status;
  }
}

/** The part of a list to read. Without it the mirror gives the first page in its usual size. */
export interface Slice {
  offset?: number;
  limit?: number;
}

type Params = Record<string, string | number | undefined>;

const kept = new Map<string, { answer: Promise<Answer<unknown>>; until: number }>();

/** The proxy says "not found" too while the service is away, but not as JSON. */
const isAway = (res: Response): boolean => (res.status >= 502 && res.status <= 504) || (res.status === 404 && !/^application\/json\b/i.test(res.headers.get('content-type') ?? ''));

async function request(url: string, fresh: boolean, attempt = 0, wasLate = false): Promise<Answer<unknown>> {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), TIMEOUT_MS);
  let isLate = false;
  const late = setTimeout(() => {
    isLate = !wasLate;
    if (isLate) abort.abort();
  }, RETRY.lateMs);
  let res: Response;
  let body: string;
  try {
    res = await fetch(url, {
      headers: { accept: 'application/json' },
      cache: fresh ? 'no-cache' : 'default',
      signal: abort.signal,
    });
    clearTimeout(late);
    body = await res.text();
  } catch (err) {
    if (isLate) return request(url, fresh, attempt, true);
    throw new ApiError(0, `${url} did not answer`, err);
  } finally {
    clearTimeout(late);
    clearTimeout(timeout);
  }
  if (isAway(res)) {
    const delay = RETRY.delaysMs[attempt];
    if (delay === undefined) throw new ApiError(503, `${url} answered ${res.status}`);
    await new Promise((resolve) => setTimeout(resolve, delay));
    return request(url, fresh, attempt + 1, wasLate);
  }
  if (!res.ok) throw new ApiError(res.status, `${url} answered ${res.status}`);
  let answer: Answer<unknown>;
  try {
    answer = JSON.parse(body) as Answer<unknown>;
  } catch (err) {
    throw new ApiError(res.status, `${url} did not answer with JSON`, err);
  }
  const { apiVersion, apiRevision = 1 } = answer?.meta ?? {};
  if (apiVersion !== API_VERSION || apiRevision < API_REVISION) {
    throw new ApiError(res.status, `${url} has version ${apiVersion}.${apiRevision} of the API, not ${API_VERSION}.${API_REVISION}`);
  }
  return answer;
}

function get(url: string, fresh: boolean): Promise<Answer<unknown>> {
  const known = kept.get(url);
  if (known && !fresh && Date.now() < known.until) return known.answer;
  // Until it arrives the request is shared; the minute starts with the answer.
  const entry = { answer: request(url, fresh), until: Infinity };
  kept.delete(url);
  kept.set(url, entry);
  entry.answer.then(
    () => {
      const now = Date.now();
      entry.until = now + KEEP_MS;
      for (const [k, e] of kept) if (e.until <= now || kept.size > KEEP_MAX) kept.delete(k);
    },
    () => {
      if (kept.get(url) === entry) kept.delete(url);
    },
  );
  return entry.answer;
}

/** A page asks for null instead of an error where "not in the register" is an answer. */
export async function orNull<T>(answer: Promise<T>): Promise<T | null> {
  try {
    return await answer;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** The resources of the mirror under /x, one method each. All methods throw an ApiError. */
export class Api {
  private readonly onAnswer: ((answer: Answer<unknown>) => void) | undefined;
  private readonly fresh: boolean;

  /** `onAnswer` sees every answer, also one used again. `fresh` asks the server even if an answer is at hand. */
  constructor(onAnswer?: (answer: Answer<unknown>) => void, fresh = false) {
    this.onAnswer = onAnswer;
    this.fresh = fresh;
  }

  private async read<T>(path: string, params: Params = {}): Promise<Answer<T>> {
    const query = new URLSearchParams(
      Object.entries(params).flatMap(([k, v]): [string, string][] => (v === undefined || v === '' ? [] : [[k, String(v)]])),
    ).toString();
    const answer = await get(`${ROOT}${path}${query ? `?${query}` : ''}`, this.fresh);
    this.onAnswer?.(answer);
    return answer as Answer<T>;
  }

  /** For a resource about one thing: without its id there is nothing to ask for. */
  private async readOne<T>(id: string, path: string, params?: Params): Promise<Answer<T>> {
    if (!id) throw new ApiError(404, `${path} needs an id`);
    return this.read<T>(path, params);
  }

  vocabulary = () => this.read<Vocabulary>('vocabulary');
  overview = () => this.read<OverviewStats>('stats/overview', { extended: 'true' });
  credentials = () => this.read<CredentialsStats>('stats/credentials');
  /** 404 for an unknown family. */
  credential = (id: string) => this.readOne<CredentialStats>(id, 'stats/credential', { id });
  /** An unknown or absent family gives the PID. */
  fields = (family?: string) => this.read<FieldsStats>('stats/fields', { family });
  /** 404 when no intended use asks for it. */
  field = (key: string) => this.readOne<FieldStats>(key, 'stats/field', { key });
  /** An unknown or absent family gives the PID. */
  combinations = (family?: string) => this.read<CombinationsStats>('stats/combinations', { family });
  ecosystem = () => this.read<EcosystemStats>('stats/ecosystem');
  uses = ({ family, category, field }: { family?: string; category?: string; field?: string }, { offset, limit }: Slice = {}) =>
    this.read<Page<UseView>>('uses', { family, category, field, offset, limit });
  /** Takes the parameters of the page's address as they are; others than the filters are left out. */
  search = (filters: SearchFilters, { offset, limit }: Slice = {}) => {
    const params: Params = Object.fromEntries(SEARCH_FILTERS.map((k) => [k, filters[k]]));
    // As the service reads it, so that "pid" and "pid " are one request. Pasted text can have tabs in it.
    params.q = filters.q?.replace(/\p{Cc}+/gu, ' ').trim();
    return this.read<Page<SearchHit>>('search', { ...params, offset, limit });
  };
  searchOptions = () => this.read<SearchOptions>('search/options');
  /** 404 when it is not in the register now. */
  party = (id: string) => this.readOne<Party>(id, `parties/${encodeURIComponent(id)}`);
  /** `party` is the hub's id, also of a party that is no longer in the register. */
  changes = ({ topic, kind, month, party }: { topic?: string; kind?: string; month?: string; party?: string }, { offset, limit }: Slice = {}) =>
    this.read<Changes>('changes', { topic, kind, month, party, extended: 'true', offset, limit });
  quality = () => this.read<Quality>('quality');
  findings = (rule: string, { offset, limit }: Slice = {}) => this.read<Page<Finding>>('quality/findings', { rule, offset, limit });
}

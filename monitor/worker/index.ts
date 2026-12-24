import { API_REVISION, API_VERSION, SEARCH_FILTERS } from '../src/lib/api-common.ts';

/**
 * Serves /api/* of the site from the mirror's /x/*. Everything else is a static file, for which the
 * Worker does not run: see run_worker_first in wrangler.jsonc.
 * The mirror is one small server, so answers are kept in Cloudflare's cache: visitors get them
 * at once, a crowd does not reach the mirror, and the site outlives an outage of it.
 *
 * The Cache API is per data centre, not global: each one asks the mirror for itself and has its
 * own last good answers. On workers.dev and in previews it does nothing, and every request
 * goes to the mirror.
 */
export interface Env {
  /** Where the mirror runs, without /x. */
  MIRROR_URL: string;
}

interface Context {
  waitUntil(work: Promise<unknown>): void;
}

/** What the Worker needs from its surroundings; the tests bring their own. */
export interface Tools {
  fetch(url: string, init: RequestInit): Promise<Response>;
  cache(): Pick<Cache, 'match' | 'put' | 'delete'>;
  now(): number;
}

/** Up to this age an answer is served as it is. */
const FRESH_S = 60;
/** From this age on one is renewed also before that, for a browser that asks for a fresh answer. */
const RENEW_S = 5;
/** Up to this age it is served at once and renewed in the background. */
const REVALIDATE_S = 3600;
/** Up to this age it is served when the mirror cannot answer. */
const KEEP_S = 7 * 86_400;
const TIMEOUT_MS = 8000;
/** After a request without any answer, those with a last good answer do not wait for the mirror again so soon. */
const PAUSE_MS = 30_000;

const PAGE = ['offset', 'limit'];
/** The resources of the contract with their parameters. Nothing else is passed on. */
const PATHS: Record<string, readonly string[]> = {
  vocabulary: [],
  'stats/overview': ['extended'],
  'stats/credentials': [],
  'stats/credential': ['id'],
  'stats/fields': ['family'],
  'stats/field': ['key'],
  'stats/combinations': ['family'],
  'stats/ecosystem': [],
  uses: ['family', 'category', 'field', ...PAGE],
  search: [...SEARCH_FILTERS, ...PAGE],
  'search/options': [],
  changes: ['topic', 'kind', 'month', 'party', 'extended', ...PAGE],
  quality: [],
  'quality/findings': ['rule', ...PAGE],
};
/** The hub's ids are UUIDs. Without dots, slashes and percent signs there is no way out of the path. */
const PARTY = /^parties\/[A-Za-z0-9_-]{1,100}$/;
/** Resources about one thing that may not exist. Elsewhere a 404 means that the mirror is not itself. */
const CAN_BE_MISSING = /^(stats\/credential|stats\/field|parties\/.*)$/;
/** The mirror's framework says this when it does not know the resource itself, as an older version of the mirror does. */
const NO_ROUTE = /"message":"Cannot GET \//;
const MAX_QUERY = 200;
const MAX_VALUE = 1000;
/** The mirror's own limits are no higher; more would only be another name for the same answer. */
const MAX_LIMIT = 500;

/** The mirror gave no usable answer. */
class MirrorError extends Error {
  readonly status: 502 | 504;
  constructor(status: 502 | 504, message: string) {
    super(message);
    this.status = status;
  }
}

function problem(status: number, error: string, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error, message }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
  });
}

/**
 * Only known parameters, in one order and one spelling: what means the same is one cache entry.
 * Null when a value cannot be meant seriously.
 */
function canonicalQuery(given: URLSearchParams, allowed: readonly string[]): string | null {
  const out = new URLSearchParams();
  for (const name of [...allowed].sort()) {
    let value = given.get(name) ?? '';
    if (/\p{Cc}/u.test(value)) return null;
    if (name === 'q') value = [...value.trim()].slice(0, MAX_QUERY).join('').trim();
    else if (PAGE.includes(name)) {
      const n = /^\d{1,7}$/.test(value) ? Number(value) : 0;
      value = n ? String(name === 'limit' ? Math.min(n, MAX_LIMIT) : n) : '';
    } else if (value.length > MAX_VALUE) return null;
    if (value) out.set(name, value);
  }
  return out.toString();
}

/** What fetch sends with `cache: 'no-cache'`. */
const wantsFresh = (request: Request) => /\b(no-cache|max-age=0)\b/i.test(request.headers.get('cache-control') ?? '');

const isJson = (res: Response) => /^application\/json\b/i.test(res.headers.get('content-type') ?? '');

/** Cloudflare compresses the answer on the way and then marks the tag as weak, so W/ is ignored. */
function hasTag(request: Request, tag: string): boolean {
  const given = (request.headers.get('if-none-match') ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
  return given.includes('*') || given.includes(tag);
}

/** The answer for the browser. The age headers are always there: a 304 replaces only headers it has. */
function deliver(request: Request, stored: Response, age: number, stale: boolean): Response {
  const tag = stored.headers.get('etag')!;
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'public, max-age=30',
    'x-content-type-options': 'nosniff',
    'x-data-age': String(age),
    'x-stale': stale ? '1' : '0',
    etag: tag,
  };
  if (hasTag(request, tag)) return new Response(null, { status: 304, headers });
  return new Response(request.method === 'HEAD' ? null : stored.body, { headers });
}

export function createWorker(tools: Tools) {
  /** When the last background renewal of an entry began, so that a crowd starts one and not hundreds. */
  const renewing = new Map<string, number>();
  let pausedUntil = 0;

  /** The mirror's answer in the form it is stored in, or the status of an answer that says no. */
  async function ask(url: string, path: string): Promise<Response | 400 | 404> {
    let res: Response;
    let body: ArrayBuffer;
    try {
      res = await tools.fetch(url, {
        // Built from nothing: no cookies and nothing else of the visitor. Within one zone Cloudflare
        // itself adds the visitor's address, taken from x-real-ip, so that gets a meaningless one.
        headers: { accept: 'application/json', 'user-agent': 'eudi-hub-monitor', 'x-real-ip': '192.0.2.1' },
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      body = await res.arrayBuffer();
    } catch (err) {
      pausedUntil = tools.now() + PAUSE_MS;
      const late = (err as Error).name === 'TimeoutError';
      throw new MirrorError(late ? 504 : 502, late ? 'The register service did not answer in time.' : 'The register service cannot be reached.');
    }
    pausedUntil = 0;
    // The proxy before the mirror answers 404 as plain text while the mirror restarts: that is no "not found".
    if (isJson(res)) {
      if (res.status === 400) return 400;
      if (res.status === 404 && CAN_BE_MISSING.test(path) && !NO_ROUTE.test(new TextDecoder().decode(body))) return 404;
      if (res.status === 200) {
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
        return new Response(body, {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': `public, max-age=${KEEP_S}`,
            etag: `"${[...hash.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')}"`,
            'x-stored-at': String(tools.now()),
          },
        });
      }
    }
    throw new MirrorError(502, `The register service answered with status ${res.status}.`);
  }

  /** Asks the mirror and brings the cache in line with what it says. */
  async function renew(url: string, path: string, key: string): Promise<Response | 400 | 404> {
    const answer = await ask(url, path);
    // A full or failing cache must not cost the visitor the answer.
    if (typeof answer === 'number') await tools.cache().delete(key).catch(() => {});
    else await tools.cache().put(key, answer.clone()).catch(() => {});
    return answer;
  }

  async function renewInBackground(url: string, path: string, key: string): Promise<void> {
    // The time and not a mere flag: a renewal that was cut off must not block the next one.
    if (tools.now() - (renewing.get(key) ?? -Infinity) < 2 * TIMEOUT_MS) return;
    renewing.set(key, tools.now());
    try {
      await renew(url, path, key);
    } catch {
      // The stored answer stays; the next request tries again.
    } finally {
      renewing.delete(key);
    }
  }

  async function handle(request: Request, env: Env, ctx: Context): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return problem(405, 'method_not_allowed', 'Only GET and HEAD.', { allow: 'GET, HEAD' });
    }
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\//, '');
    const allowed = Object.hasOwn(PATHS, path) ? PATHS[path]! : PARTY.test(path) ? [] : null;
    if (!allowed) return problem(404, 'not_found', 'There is no such resource.');
    const query = canonicalQuery(url.searchParams, allowed);
    if (query === null) return problem(400, 'bad_request', 'A parameter is not valid.');

    const target = `${env.MIRROR_URL.replace(/\/+$/, '')}/x/${path}${query ? `?${query}` : ''}`;
    // With the version, a new site never gets an answer that was stored for the old one.
    const key = `${url.origin}/api/${path}?v=${API_VERSION}.${API_REVISION}${query ? `&${query}` : ''}`;

    const stored = await tools.cache().match(key).catch(() => undefined);
    const age = stored ? Math.max(0, Math.floor((tools.now() - Number(stored.headers.get('x-stored-at'))) / 1000)) : Infinity;
    if (stored && age < REVALIDATE_S) {
      if (age >= (wantsFresh(request) ? RENEW_S : FRESH_S)) ctx.waitUntil(renewInBackground(target, path, key));
      return deliver(request, stored, age, false);
    }
    const fallback = stored && age <= KEEP_S ? stored : undefined;
    if (fallback && tools.now() < pausedUntil) return deliver(request, fallback, age, true);
    try {
      const answer = await renew(target, path, key);
      if (answer === 404) return problem(404, 'not_found', 'This is not in the current register.');
      if (answer === 400) return problem(400, 'bad_request', 'The register service does not accept this request.');
      return deliver(request, answer, 0, false);
    } catch (err) {
      if (fallback) return deliver(request, fallback, age, true);
      if (err instanceof MirrorError) return problem(err.status, err.status === 504 ? 'gateway_timeout' : 'bad_gateway', err.message);
      throw err;
    }
  }

  return { fetch: handle };
}

export default createWorker({
  fetch: (url, init) => fetch(url, init),
  // `default` is Cloudflare's own addition to the standard CacheStorage.
  cache: () => (caches as unknown as { default: Cache }).default,
  now: () => Date.now(),
});

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { type Env, createWorker } from './index.ts';

const SITE = 'https://monitor.example';
const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' };

/** What the fake mirror answers next; each test sets it. */
let mirror: (url: string, init: RequestInit) => Response | Promise<Response>;
let asked: { url: string; init: RequestInit }[];
let store: Map<string, Response>;
let now: number;
let background: Promise<unknown>[];
let worker: ReturnType<typeof createWorker>;

beforeEach(() => {
  mirror = () => new Response('{"data":1}', { headers: JSON_TYPE });
  asked = [];
  store = new Map();
  now = Date.parse('2026-12-24T12:00:00Z');
  background = [];
  worker = createWorker({
    fetch: async (url, init) => {
      asked.push({ url, init });
      return mirror(url, init);
    },
    cache: () => ({
      match: async (key) => store.get(String(key))?.clone(),
      put: async (key, res) => void store.set(String(key), res),
      delete: async (key) => store.delete(String(key)),
    }),
    now: () => now,
  });
});

const env: Env = { MIRROR_URL: 'https://mirror.example/' };
const get = (path: string, init?: RequestInit) =>
  worker.fetch(new Request(`${SITE}${path}`, init), env, { waitUntil: (work) => void background.push(work) });
const later = (seconds: number) => (now += seconds * 1000);
const down = () => {
  throw new TypeError('fetch failed');
};
const timeout = () => {
  throw new DOMException('too late', 'TimeoutError');
};

test('forwards a resource and answers with a fixed set of headers', async () => {
  mirror = () => new Response('{"data":1}', { headers: { ...JSON_TYPE, 'set-cookie': 'a=b', server: 'mirror', 'x-powered-by': 'nest' } });
  const res = await get('/api/stats/overview');
  assert.equal(asked[0]!.url, 'https://mirror.example/x/stats/overview');
  assert.equal(await res.text(), '{"data":1}');
  assert.match(res.headers.get('etag')!, /^"[0-9a-f]{32}"$/);
  assert.deepEqual(Object.fromEntries([...res.headers].filter(([k]) => k !== 'etag')), {
    'cache-control': 'public, max-age=30',
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'x-data-age': '0',
    'x-stale': '0',
  });
});

test('sends nothing about the visitor to the mirror', async () => {
  await get('/api/quality', { headers: { cookie: 'a=b', authorization: 'x', 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.9', 'user-agent': 'me' } });
  const sent = asked[0]!.init.headers as Record<string, string>;
  assert.deepEqual(Object.keys(sent).sort(), ['accept', 'user-agent', 'x-real-ip']);
  assert.ok(!JSON.stringify(sent).includes('203.0.113.9'));
  assert.equal(asked[0]!.init.redirect, 'manual');
});

test('a fresh answer comes from the cache', async () => {
  await get('/api/quality');
  later(59);
  const res = await get('/api/quality');
  assert.equal(asked.length, 1);
  assert.equal(res.headers.get('x-data-age'), '59');
  assert.equal(await res.text(), '{"data":1}');
  assert.equal(background.length, 0);
});

test('an older one is served at once and renewed in the background', async () => {
  await get('/api/quality');
  later(600);
  mirror = () => new Response('{"data":2}', { headers: JSON_TYPE });
  const res = await get('/api/quality');
  assert.equal(await res.text(), '{"data":1}');
  assert.equal(res.headers.get('x-stale'), '0');
  await Promise.all(background);
  assert.equal(await (await get('/api/quality')).text(), '{"data":2}');
  assert.equal(asked.length, 2);
});

test('a browser that asks for a fresh answer has a younger one renewed, but not at every request', async () => {
  const fresh = { headers: { 'cache-control': 'max-age=0' } };
  await get('/api/quality');
  mirror = () => new Response('{"data":2}', { headers: JSON_TYPE });
  later(4);
  await get('/api/quality', fresh);
  assert.equal(background.length, 0);
  later(1);
  assert.equal(await (await get('/api/quality', fresh)).text(), '{"data":1}');
  await Promise.all(background);
  assert.equal(await (await get('/api/quality', fresh)).text(), '{"data":2}');
  assert.equal(asked.length, 2);
});

test('a crowd starts one renewal', async () => {
  await get('/api/quality');
  later(600);
  let finish!: (res: Response) => void;
  mirror = () => new Promise((done) => (finish = done));
  await Promise.all([get('/api/quality'), get('/api/quality'), get('/api/quality')]);
  assert.equal(asked.length, 2);
  finish(new Response('{"data":2}', { headers: JSON_TYPE }));
  await Promise.all(background);
  assert.equal(await (await get('/api/quality')).text(), '{"data":2}');
});

test('a failed renewal leaves the stored answer', async () => {
  await get('/api/quality');
  later(600);
  mirror = down;
  await get('/api/quality');
  await Promise.all(background);
  assert.equal((await get('/api/quality')).status, 200);
});

test('after an hour the mirror is waited for', async () => {
  await get('/api/quality');
  later(3601);
  mirror = () => new Response('{"data":2}', { headers: JSON_TYPE });
  assert.equal(await (await get('/api/quality')).text(), '{"data":2}');
});

for (const [name, answer] of Object.entries({
  'cannot be reached': down,
  'does not answer in time': timeout,
  'answers 500': () => new Response('{}', { status: 500, headers: JSON_TYPE }),
  'answers 429': () => new Response('{}', { status: 429, headers: JSON_TYPE }),
  // Its proxy, while the mirror restarts.
  'is replaced by a 404 of the proxy': () => new Response('404 page not found', { status: 404, headers: { 'content-type': 'text/plain' } }),
  'does not know a resource it must have': () => new Response('{}', { status: 404, headers: JSON_TYPE }),
  'answers with a page': () => new Response('<html>', { headers: { 'content-type': 'text/html' } }),
  'redirects': () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }),
})) {
  test(`the last good answer is served when the mirror ${name}`, async () => {
    await get('/api/quality');
    later(2 * 86_400);
    mirror = answer;
    const res = await get('/api/quality');
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '{"data":1}');
    assert.equal(res.headers.get('x-stale'), '1');
    assert.equal(res.headers.get('x-data-age'), String(2 * 86_400));
    // But not for ever.
    later(6 * 86_400);
    assert.ok((await get('/api/quality')).status >= 502);
  });
}

test('without a stored answer an outage is an error', async () => {
  mirror = down;
  const res = await get('/api/quality');
  assert.equal(res.status, 502);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Object.keys(await res.json() as object), ['error', 'message']);
  mirror = timeout;
  assert.equal((await get('/api/quality')).status, 504);
});

test('during an outage not every visitor waits for the mirror', async () => {
  await get('/api/quality');
  await get('/api/vocabulary');
  later(7200);
  mirror = timeout;
  await get('/api/quality');
  assert.equal((await get('/api/vocabulary')).headers.get('x-stale'), '1');
  assert.equal(asked.length, 3);
  later(31);
  await get('/api/vocabulary');
  assert.equal(asked.length, 4);
});

test('only JSON is stored', async () => {
  mirror = () => new Response('<html>', { headers: { 'content-type': 'text/html' } });
  assert.equal((await get('/api/quality')).status, 502);
  assert.equal(store.size, 0);
});

test('"not in the register" is passed on and not stored', async () => {
  const path = '/api/parties/01a116ad-8ab8-72ed-a3c9-489b2b62602d';
  await get(path);
  assert.equal(store.size, 1);
  later(7200);
  mirror = () => new Response('{"statusCode":404}', { status: 404, headers: JSON_TYPE });
  const res = await get(path);
  assert.equal(res.status, 404);
  assert.equal(((await res.json()) as { error: string }).error, 'not_found');
  assert.equal(store.size, 0);
  mirror = () => new Response('{}', { status: 400, headers: JSON_TYPE });
  assert.equal((await get('/api/search?q=a')).status, 400);
  assert.equal(store.size, 0);
});

test('a mirror that does not know the resource says nothing about the party', async () => {
  const path = '/api/parties/01a116ad-8ab8-72ed-a3c9-489b2b62602d';
  await get(path);
  later(7200);
  const message = 'Cannot GET /x/parties/01a116ad-8ab8-72ed-a3c9-489b2b62602d';
  mirror = () => new Response(JSON.stringify({ error: 'not_found', message }), { status: 404, headers: JSON_TYPE });
  const res = await get(path);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-stale'), '1');
  assert.equal(store.size, 1);
});

test('only the resources of the contract are reachable', async () => {
  const paths = [
    '/api/', '/api/status', '/api/export', '/api/stats', '/api/stats/', '/api/stats/overview/', '/api//quality', '/api/parties', '/api/parties/',
    '/api/parties/a/b', '/api/parties/..%2F..%2Fwrp', '/api/parties/%2e%2e', '/api/parties/a.b', '/api/parties/a%00', '/api/%2e%2e/wrp', '/api/../wrp/x',
    '/api/stats%2Foverview', '/api/toString', '/quality', '/api/__proto__', `/api/parties/${'a'.repeat(101)}`,
  ];
  for (const path of paths) assert.equal((await get(path)).status, 404, path);
  assert.equal(asked.length, 0);
});

test('requests that mean the same are one entry in the cache', async () => {
  const same = [
    '/api/search?q=pid&role=issuer&limit=20',
    '/api/search?limit=020&role=issuer&q=%20pid%20&family=&offset=0',
    '/api/search?utm_source=x&role=issuer&role=both&q=pid&limit=20&offset=-1&v=7',
  ];
  for (const path of same) await get(path);
  assert.deepEqual(asked.map((a) => a.url), ['https://mirror.example/x/search?limit=20&q=pid&role=issuer']);
  assert.equal(store.size, 1);
});

test('the changes of one party, with all kinds of events', async () => {
  await get('/api/changes?party=0190-ab&extended=true&limit=20');
  await get('/api/stats/overview?extended=true');
  assert.deepEqual(asked.map((a) => a.url.replace('https://mirror.example/x/', '')), ['changes?extended=true&limit=20&party=0190-ab', 'stats/overview?extended=true']);
});

test('parameters are cut to size, or refused', async () => {
  await get(`/api/search?q=${'ä'.repeat(300)}&limit=99999&family=type:urn:a%26b`);
  const { searchParams } = new URL(asked[0]!.url);
  assert.equal(searchParams.get('q'), 'ä'.repeat(200));
  assert.equal(searchParams.get('limit'), '500');
  assert.equal(searchParams.get('family'), 'type:urn:a&b');
  for (const query of ['q=a%0d%0ab', 'field=a%00', `combo=${'a'.repeat(1001)}`]) {
    assert.equal((await get(`/api/search?${query}`)).status, 400, query);
  }
  assert.equal(asked.length, 1);
});

test('only GET and HEAD', async () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const res = await get('/api/quality', { method });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'GET, HEAD');
  }
  assert.equal(asked.length, 0);
  const head = await get('/api/quality', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('an answer the browser has already is not sent again', async () => {
  const tag = (await get('/api/quality')).headers.get('etag')!;
  for (const given of [tag, `W/${tag}`, `"other", W/${tag}`, '*']) {
    const res = await get('/api/quality', { headers: { 'if-none-match': given } });
    assert.equal(res.status, 304, given);
    assert.equal(res.headers.get('etag'), tag);
    // A browser keeps the headers a 304 does not mention: an outage that is over must not stick.
    assert.equal(res.headers.get('x-stale'), '0');
  }
  assert.equal((await get('/api/quality', { headers: { 'if-none-match': '"other"' } })).status, 200);
});

test('a failing cache does not cost the answer', async () => {
  const broken = createWorker({
    fetch: async () => mirror('', {}),
    cache: () => ({ match: () => Promise.reject(new Error()), put: () => Promise.reject(new Error()), delete: () => Promise.reject(new Error()) }),
    now: () => now,
  });
  assert.equal((await broken.fetch(new Request(`${SITE}/api/quality`), env, { waitUntil() {} })).status, 200);
});

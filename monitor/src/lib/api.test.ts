import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { API_REVISION, API_VERSION } from './api-common.ts';
import { Api, ApiError, RETRY, orNull } from './api.ts';
import type { Answer } from './contract.ts';

const realFetch = globalThis.fetch;
let urls: string[];
let modes: (string | undefined)[];
let respond: () => Response | Promise<Response>;

RETRY.delaysMs = [0, 0];
/** An error as the service sends it. */
const refusal = (status: number) => new Response('{}', { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const answer = (data: unknown, headers: Record<string, string> = {}, meta: object = { apiVersion: API_VERSION, apiRevision: API_REVISION, state: 's1' }) =>
  new Response(JSON.stringify({ meta, data }), { headers });

/** The module keeps answers by address; each test asks for addresses of its own. */
let n = 0;
const fresh = () => `rule-${++n}`;

beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  urls = [];
  modes = [];
  respond = () => answer({ ok: true });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    urls.push(url);
    modes.push(init?.cache);
    // As the real one, it ends when it is given up.
    const givenUp = new Promise<never>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
    return Promise.race([respond(), givenUp]);
  }) as typeof fetch;
});
afterEach(() => {
  mock.timers.reset();
  globalThis.fetch = realFetch;
});

test('asks for each resource with its parameters, without empty ones', async () => {
  const api = new Api();
  await api.uses({ family: 'pid', category: '' }, { offset: 0, limit: 20 });
  await api.field('pid|address/locality');
  await api.party('a/b');
  await api.search({ q: ' a\tb ', role: '', field: 'pid|x', page: 'junk' } as object, { offset: 20 });
  assert.deepEqual(urls, [
    '/api/uses?family=pid&offset=0&limit=20',
    '/api/stats/field?key=pid%7Caddress%2Flocality',
    '/api/parties/a%2Fb',
    '/api/search?q=a+b&field=pid%7Cx&offset=20',
  ]);
});

test('an answer is used again for a minute', async () => {
  const rule = fresh();
  await new Api().findings(rule);
  mock.timers.tick(59_000);
  await new Api().findings(rule);
  assert.equal(urls.length, 1);
  mock.timers.tick(2_000);
  await new Api().findings(rule);
  assert.equal(urls.length, 2);
  await new Api(undefined, true).findings(rule);
  assert.deepEqual(modes, ['default', 'default', 'no-cache']);
});

test('requests under way are shared, failed ones are tried again', async () => {
  const rule = fresh();
  respond = () => new Response('{}', { status: 502 });
  const both = await Promise.allSettled([new Api().findings(rule), new Api().findings(rule)]);
  assert.deepEqual(both.map((r) => r.status), ['rejected', 'rejected']);
  assert.equal(urls.length, 1 + RETRY.delaysMs.length);
  respond = () => answer(1);
  assert.equal((await new Api().findings(rule)).data as unknown, 1);
});

test('tells what went wrong', async () => {
  const status = async () => {
    const err = await new Api().findings(fresh()).catch((e: unknown) => e);
    assert.ok(err instanceof ApiError);
    return err.status;
  };
  respond = () => new Response('{}', { status: 503 });
  assert.equal(await status(), 503);
  respond = () => {
    throw new TypeError('no network');
  };
  assert.equal(await status(), 0);
  // The page of some other server, or a mirror that is newer than the site.
  respond = () => new Response('<html>');
  assert.equal(await status(), 200);
  respond = () => answer(1, {}, { apiVersion: API_VERSION + 1, apiRevision: API_REVISION });
  assert.equal(await status(), 200);
  // A mirror without the additions this site needs. More of them do no harm.
  respond = () => answer(1, {}, { apiVersion: API_VERSION });
  assert.equal(await status(), 200);
  respond = () => answer(1, {}, { apiVersion: API_VERSION, apiRevision: API_REVISION + 1 });
  await new Api().findings(fresh());
});

test('what is not in the register is null, other errors stay errors', async () => {
  respond = () => refusal(404);
  assert.equal(await orNull(new Api().party('gone')), null);
  assert.equal(await orNull(new Api().party('')), null);
  assert.equal(urls.length, 1);
  respond = () => refusal(500);
  await assert.rejects(orNull(new Api().party('other')), ApiError);
});

test('waits while the service restarts, when only the proxy before it answers', async () => {
  const answers = [new Response('404 page not found\n', { status: 404, headers: { 'content-type': 'text/plain' } }), refusal(503), answer(1)];
  respond = () => answers.shift()!;
  assert.equal((await new Api().findings(fresh())).data as unknown, 1);
  assert.equal(urls.length, 3);
  // The proxy's "not found" says nothing about the party.
  respond = () => new Response('404 page not found\n', { status: 404, headers: { 'content-type': 'text/plain' } });
  await assert.rejects(orNull(new Api().party('someone')), (err) => err instanceof ApiError && err.status === 503);
});

test('a request that hangs is sent once more', async () => {
  const { lateMs } = RETRY;
  RETRY.lateMs = 20;
  try {
    const answers = [new Promise<Response>(() => {}), answer(1)];
    respond = () => answers.shift()!;
    assert.equal((await new Api().findings(fresh())).data as unknown, 1);
    assert.equal(urls.length, 2);
    // The second time it may take longer.
    const slow = [new Promise<Response>(() => {}), new Promise<Response>((r) => setTimeout(() => r(answer(2)), 60))];
    respond = () => slow.shift()!;
    assert.equal((await new Api().findings(fresh())).data as unknown, 2);
    assert.equal(urls.length, 4);
  } finally {
    RETRY.lateMs = lateMs;
  }
});

test('reports every answer, also one used again', async () => {
  const seen: Answer<unknown>[] = [];
  const api = new Api((a) => seen.push(a));
  const rule = fresh();
  await api.findings(rule);
  await api.findings(rule);
  assert.equal(seen.length, 2);
});

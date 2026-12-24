import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { API_REVISION, API_VERSION } from './api-common.ts';
import { Api, ApiError, type Received, orNull } from './api.ts';

const realFetch = globalThis.fetch;
let urls: string[];
let modes: (string | undefined)[];
let respond: () => Response | Promise<Response>;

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
    return respond();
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
  assert.equal(urls.length, 1);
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
  respond = () => new Response('{}', { status: 404 });
  assert.equal(await orNull(new Api().party('gone')), null);
  assert.equal(await orNull(new Api().party('')), null);
  assert.equal(urls.length, 1);
  respond = () => new Response('{}', { status: 502 });
  await assert.rejects(orNull(new Api().party('other')), ApiError);
});

test('reports every answer and its age when the mirror is out of reach', async () => {
  const seen: Received<unknown>[] = [];
  const api = new Api((a) => seen.push(a));
  respond = () => answer(1, { 'x-stale': '1', 'x-data-age': '7200' });
  const rule = fresh();
  await api.findings(rule);
  await api.findings(rule);
  respond = () => answer(1, { 'x-stale': '0', 'x-data-age': '40' });
  await api.findings(fresh());
  assert.deepEqual(seen.map((a) => a.staleFor), [7200, 7200, null]);
});

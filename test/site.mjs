// The EUDI Hub Monitor as the service serves it (src/monitor/site.ts). Needs the built site: npm ci && npm run build in monitor/.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import { PID, sd, startHub, use, wrp } from './fake-hub.mjs';

const require = createRequire(import.meta.url);
require('reflect-metadata');
const { Logger } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module.js');
const { configureApp } = require('../dist/bootstrap.js');
const { loadConfig } = require('../dist/config.js');
Logger.overrideLogger(['error']);

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `: ${detail}`}`);
};
const same = (name, got, want) => {
  try {
    assert.deepEqual(got, want);
    check(name, true);
  } catch {
    check(name, false, `${JSON.stringify(got)} instead of ${JSON.stringify(want)}`);
  }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'api4rpri-site-'));
const hub = await startHub();
hub.publish([wrp(1, [use('u1', [sd(PID)])]), wrp(2, [use('u2', [sd(PID, ['family_name'])])])]);
const env = { DATA_DIR: path.join(tmp, 'data'), HUB_BASE_URL: hub.url, PUBLIC_BASE_URL: 'http://mirror.test', SOURCE_CA_URLS: '', MONITOR_URL: 'https://Monitor.test/' };

// ---- Settings
same('off without MONITOR_URL', [loadConfig({ ...env, MONITOR_URL: '' }).monitor, loadConfig({ ...env, MONITOR_URL: undefined }).monitor], [undefined, undefined]);
for (const bad of ['monitor.test', 'ftp://monitor.test', 'https://monitor.test/site', 'https://mirror.test:8443']) {
  assert.throws(() => loadConfig({ ...env, MONITOR_URL: bad }), /MONITOR_URL/);
  check(`refused: ${bad}`, true);
}

const start = async (cfg) => {
  const app = await NestFactory.create(AppModule.register(cfg), { logger: false });
  configureApp(app, cfg);
  await app.listen(0, '127.0.0.1');
  return app;
};
const cfg = loadConfig(env);
const app = await start(cfg);
const get = (p, { host = 'monitor.test', method = 'GET', at = app, ...headers } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request({ port: at.getHttpServer().address().port, host: '127.0.0.1', path: p, method, headers: { host, ...headers } }, (r) => {
      const chunks = [];
      r.on('data', (d) => chunks.push(d)).on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject).end();
  });
for (let i = 0; (await get('/x/vocabulary', { host: 'mirror.test' })).status !== 200; i++) {
  assert.ok(i < 100, 'the service did not read the register');
  await new Promise((r) => setTimeout(r, 100));
}

try {
  // ---- Files
  const index = await get('/');
  const html = index.body.toString();
  check('the page', index.status === 200 && index.headers['content-type'] === 'text/html; charset=utf-8' && html.includes('<title>EUDI Hub Monitor</title>'));
  same('... asked for again every time', index.headers['cache-control'], 'no-cache');
  const csp = index.headers['content-security-policy'];
  check('... with the security headers', /default-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp) && index.headers['x-content-type-options'] === 'nosniff' && !!index.headers['referrer-policy'] && !!index.headers['permissions-policy']);
  check('... 304 for a known ETag', (await get('/', { 'if-none-match': index.headers.etag })).status === 304);
  const files = [...html.matchAll(/(?:src|href)="(\/[^"#]+)"/g)].map((m) => m[1]);
  check('the page has a script and a stylesheet', files.some((f) => /^\/assets\/.*\.js$/.test(f)) && files.some((f) => /^\/assets\/.*\.css$/.test(f)), files.join());
  const css = await get(files.find((f) => f.endsWith('.css')));
  const fonts = [...css.body.toString().matchAll(/url\(["']?(\/assets\/[^"')]+)/g)].map((m) => m[1]);
  check('the stylesheet has fonts', fonts.length > 0);
  for (const f of [...files, ...fonts]) {
    const [plain, gz] = [await get(f), await get(f, { 'accept-encoding': 'gzip' })];
    const type = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' }[path.extname(f)];
    check(`${f}: type and caching`, plain.status === 200 && !!type && plain.headers['content-type'] === type && plain.headers['cache-control'] === (f.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'));
    check('... compressed where that helps', type === 'font/woff2' ? !gz.headers['content-encoding'] && gz.body.equals(plain.body) : gz.headers['content-encoding'] === 'gzip' && gunzipSync(gz.body).equals(plain.body) && gz.headers.etag !== plain.headers.etag);
  }
  const head = await get('/', { method: 'HEAD' });
  check('HEAD', head.status === 200 && head.body.length === 0 && Number(head.headers['content-length']) > 0);
  const missing = await get('/nothing/here');
  check('a page of its own for what is not there', missing.status === 404 && missing.body.toString().includes('Not found') && missing.headers['cache-control'] === 'no-store' && !!missing.headers['content-security-policy']);
  same('no way out of the folder', await Promise.all(['/../package.json', '/%2e%2e/package.json', '/assets/../../package.json', '/..%2fpackage.json', '//index.html', '/assets', '/assets/'].map(async (p) => (await get(p)).status)), Array(7).fill(404));
  same('other methods are refused', await Promise.all(['POST', 'PUT', 'DELETE', 'OPTIONS'].map(async (method) => (await get('/x/subscriptions', { method })).status)), Array(4).fill(405));

  // ---- The analysis under /api
  const resources = ['vocabulary', 'stats/overview?extended=true', 'stats/credentials', 'stats/credential?id=pid', 'stats/fields?family=pid', 'stats/field?key=pid%7Cgiven_name', 'stats/combinations', 'stats/ecosystem', 'uses?limit=1&offset=1', 'search?q=wrp&asks=pid', 'search/options', 'changes?extended=true&party=id-1', 'quality', 'quality/findings?rule=x', 'parties/id-1'];
  for (const r of resources) {
    const [site, mirror] = [await get(`/api/${r}`), await get(`/x/${r}`, { host: 'mirror.test' })];
    check(`/api/${r}`, site.status === 200 && site.body.equals(mirror.body) && site.headers.etag === mirror.headers.etag, String(site.status));
  }
  const gone = await get('/api/parties/nobody');
  check('a party that is not there: 404 as JSON, which the site tells from that of a proxy', gone.status === 404 && gone.headers['content-type'].startsWith('application/json'));
  const others = ['/api', '/api/', '/api/subscriptions', '/api/attestation-types', '/api/search.csv', '/api/parties/a/b', '/api/parties/../../status', '/api/vocabulary/', '/x/vocabulary', '/wrp', '/status', '/health', '/ui', '/openapi.json'];
  same('nothing else of the service is on this host name', await Promise.all(others.map(async (p) => (await get(p)).status)), Array(others.length).fill(404));

  // ---- Host names
  same('the port, the case and a final dot do not matter', await Promise.all(['monitor.test:443', 'MONITOR.test', 'monitor.test.'].map(async (host) => (await get('/', { host })).body.equals(index.body))), [true, true, true]);
  for (const host of ['mirror.test', '127.0.0.1:3000', 'monitor.test.evil.example', 'xmonitor.test']) {
    const [root, status, api, asset] = await Promise.all(['/', '/status', '/api/vocabulary', files.find((f) => f.endsWith('.css'))].map((p) => get(p, { host })));
    check(`${host} has the service and not the site`, !root.body.includes('EUDI Hub Monitor</title>') && status.status === 200 && api.status === 404 && asset.status === 404 && !status.headers['content-security-policy']);
  }
  check('X-Forwarded-Host does not choose the site', !(await get('/', { host: 'mirror.test', 'x-forwarded-host': 'monitor.test' })).body.includes('EUDI Hub Monitor</title>'));

  const off = await start(loadConfig({ ...env, DATA_DIR: path.join(tmp, 'off'), MONITOR_URL: '' }));
  check('without MONITOR_URL there is no site on any host name', !(await get('/', { at: off })).body.includes('EUDI Hub Monitor</title>') && (await get('/status', { at: off })).status === 200);
  await off.close();
  await assert.rejects(start({ ...cfg, monitor: { ...cfg.monitor, dir: tmp } }), /npm run build/);
  check('a service without the built site says what is missing', true);
} finally {
  await app.close();
  hub.server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n${passed}/${passed + failed} site checks passed`);
process.exit(failed ? 1 : 0);

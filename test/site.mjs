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
const { Test } = require('@nestjs/testing');
const { InMemoryMailTransport, MailTransport } = require('@nestjs/mail');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module.js');
const { configureApp } = require('../dist/bootstrap.js');
const { loadConfig } = require('../dist/config.js');
const { SyncService } = require('../dist/sync/sync.service.js');
const { DeliveryService } = require('../dist/notify/delivery.service.js');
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

const privacy = {
  PRIVACY_OPERATOR: 'Ada Example', PRIVACY_ADDRESS: 'Street 1, 12345 City', PRIVACY_EMAIL: 'privacy@monitor.test', PRIVACY_AUTHORITY: 'Authority', PRIVACY_HOSTING: 'own',
  PRIVACY_MAIL_PROVIDER: 'Mail Ltd', PRIVACY_MAIL_LOG_DAYS: '31', PRIVACY_TRANSFER: 'To the USA.', PRIVACY_TRANSFER_DE: 'In die USA.', PRIVACY_LOG_DAYS: '30', PRIVACY_ACCESS_LOG_DAYS: '0',
};
const withMail = { ...env, ...privacy, NOTIFICATIONS_ENABLED: 'true', NOTIFY_DATA_DIR: path.join(tmp, 'n'), SMTP_URL: 'smtp://127.0.0.1:1', MAIL_FROM: 'n@mirror.test' };
/** The register runs all the same: a wrong setting leaves out the notice, and the mails that need it. */
const without = (extra, said) => {
  const c = loadConfig({ ...withMail, ...extra });
  return !c.monitor?.privacy && !!c.notifications && !c.notifications.mail && said.test(c.problems[0]) && c.problems.some((p) => p.startsWith('E-mail is not offered'));
};
check('complete settings are no problem', loadConfig(withMail).problems.length === 0 && !!loadConfig(withMail).notifications.mail && loadConfig(env).problems.length === 0);
for (const name of Object.keys(privacy).filter((n) => n !== 'PRIVACY_AUTHORITY')) check(`no privacy notice without ${name}`, without({ [name]: '' }, new RegExp(`also needs ${name}$`)));
check('... without a monitor', without({ MONITOR_URL: '' }, /needs MONITOR_URL/));
check('... with something else than days', without({ PRIVACY_LOG_DAYS: 'a month' }, /PRIVACY_LOG_DAYS must be/));
check('... with something else than an address for mails', without({ PRIVACY_EMAIL: 'ada' }, /PRIVACY_EMAIL must be/));
for (const [name, value] of [['SMTP_URL', '"smtp://127.0.0.1:1"'], ['SMTP_URL', 'smtps://user:secret/#1@mail.example:465'], ['SMTP_URL', 'mail.example'], ['SMTP_URL', 'https://mail.example'], ['MAIL_FROM', 'nobody'], ['MAIL_FROM', '"Name <n@mirror.test>"']]) {
  const c = loadConfig({ ...withMail, [name]: value });
  check(`no mails with ${name}=${value}`, !c.notifications.mail && c.problems.length === 1 && c.problems[0].includes(name) && !c.problems[0].includes('secret'));
}
for (const only of [{ CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32) }, { CLOUDFLARE_API_TOKEN: 't' }]) check(`the notice names the mail provider with ${Object.keys(only)}`, without({ SMTP_URL: '', PRIVACY_MAIL_PROVIDER: '', ...only }, /also needs PRIVACY_MAIL_PROVIDER$/));
check('blank settings count as not set', loadConfig({ ...env, NOTIFICATIONS_ENABLED: 'true', NOTIFY_DATA_DIR: path.join(tmp, 'n'), CLOUDFLARE_ACCOUNT_ID: ' ', CLOUDFLARE_API_TOKEN: ' ' }).problems.length === 0);
check('a sender with a name', loadConfig({ ...withMail, MAIL_FROM: 'EUDI Hub Monitor <n@mirror.test>' }).problems.length === 0);
check('a notice somewhere else does for mails', loadConfig({ ...withMail, PRIVACY_EMAIL: '', PRIVACY_NOTICE_URL: 'https://x.example' }).notifications.mail.privacyNoticeUrl === 'https://x.example');
check('the page comes before a notice somewhere else', loadConfig({ ...withMail, PRIVACY_NOTICE_URL: 'https://x.example' }).notifications.mail.privacyNoticeUrl === 'https://monitor.test/#/privacy');
const lean = loadConfig({ ...env, ...privacy, PRIVACY_MAIL_PROVIDER: '', PRIVACY_MAIL_LOG_DAYS: '', PRIVACY_TRANSFER: 'none', PRIVACY_TRANSFER_DE: '', PRIVACY_HOSTING: 'Host, Germany', PRIVACY_ACCESS_LOG_DAYS: '7' });
same('a notice without mails', [lean.monitor.privacy.mail, lean.monitor.privacy.transfer, lean.monitor.privacy.hosting, lean.monitor.privacy.accessLogDays], [null, null, 'Host, Germany', 7]);

const start = async (cfg, mails) => {
  const app = mails
    ? (await Test.createTestingModule({ imports: [AppModule.register(cfg)] }).overrideProvider(MailTransport).useValue(mails).compile()).createNestApplication()
    : await NestFactory.create(AppModule.register(cfg), { logger: false });
  configureApp(app, cfg);
  await app.listen(0, '127.0.0.1');
  return app;
};
const cfg = loadConfig(env);
const app = await start(cfg);
const get = (p, { host = 'monitor.test', method = 'GET', at = app, body, ...headers } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request({ port: at.getHttpServer().address().port, host: '127.0.0.1', path: p, method, headers: { host, ...headers } }, (r) => {
      const chunks = [];
      r.on('data', (d) => chunks.push(d)).on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject).end(body);
  });
const ready = async (at) => {
  for (let i = 0; (await get('/x/vocabulary', { host: 'mirror.test', at })).status !== 200; i++) {
    assert.ok(i < 100, 'the service did not read the register');
    await new Promise((r) => setTimeout(r, 100));
  }
};
await ready(app);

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
  same('other methods are refused', await Promise.all(['POST', 'PUT', 'DELETE', 'OPTIONS'].flatMap((method) => ['/x/subscriptions', '/api/subscriptions', '/api/search'].map(async (p) => (await get(p, { method })).status))), Array(12).fill(405));

  // ---- The analysis under /api
  const resources = ['vocabulary', 'stats/overview?extended=true', 'stats/credentials', 'stats/credential?id=pid', 'stats/fields?family=pid', 'stats/field?key=pid%7Cgiven_name', 'stats/combinations', 'stats/ecosystem', 'uses?limit=1&offset=1', 'search?q=wrp&asks=pid', 'search/options', 'changes?extended=true&party=id-1', 'quality', 'quality/findings?rule=x', 'parties/id-1', 'search.csv?asks=pid&lang=de', `attestation-requests.atom?credentialMeta=${encodeURIComponent(PID)}`];
  for (const r of resources) {
    const [site, mirror] = [await get(`/api/${r}`), await get(`/x/${r}`, { host: 'mirror.test' })];
    check(`/api/${r}`, site.status === 200 && site.body.equals(mirror.body) && site.headers.etag === mirror.headers.etag, String(site.status));
  }
  const gone = await get('/api/parties/nobody');
  check('a party that is not there: 404 as JSON, which the site tells from that of a proxy', gone.status === 404 && gone.headers['content-type'].startsWith('application/json'));
  const others = ['/api', '/api/', '/api/subscriptions', '/api/subscriptions/x/confirm', '/api/attestation-types', '/api/feed.atom', '/api/export', '/api/parties/a/b', '/api/parties/../../status', '/api/vocabulary/', '/x/vocabulary', '/wrp', '/status', '/health', '/ui', '/openapi.json'];
  same('nothing else of the service is on this host name', await Promise.all(others.map(async (p) => (await get(p)).status)), Array(others.length).fill(404));

  // ---- Links for people lead to this host name
  const json = (r) => JSON.parse(r.body.toString());
  same('links', json(await get('/api/vocabulary')).data.links, { requestsFeed: 'https://monitor.test/api/attestation-requests.atom', subscribe: null, searchCsv: 'https://monitor.test/api/search.csv', privacy: null });
  same('no privacy notice without the settings', (await get('/api/privacy')).status, 404);
  const atom = (await get('/x/attestation-requests.atom?identifier=x', { host: 'mirror.test' })).body.toString();
  check('... also in the feed at its former address', atom.includes('rel="self" href="https://monitor.test/api/attestation-requests.atom?identifier=x"') && atom.includes('href="https://monitor.test/"'), atom);

  // ---- Notifications
  const mails = new InMemoryMailTransport();
  const on = await start(loadConfig({ ...env, DATA_DIR: path.join(tmp, 'on'), NOTIFY_DATA_DIR: path.join(tmp, 'notify'), NOTIFICATIONS_ENABLED: 'true', SMTP_URL: 'smtp://127.0.0.1:1', MAIL_FROM: 'Register <notify@mirror.test>', ...privacy }), mails);
  await ready(on);
  const ask = (method, p, { json: body, token, host } = {}) => get(`/api/subscriptions${p}`, { at: on, method, ...(host ? { host } : {}), ...(body ? { body: JSON.stringify(body), 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) });
  same('the page to subscribe', json(await get('/api/vocabulary', { at: on })).data.links.subscribe, 'https://monitor.test/#/notify');
  same('what is offered', json(await ask('GET', '')), { channels: ['webhook', 'email'], privacy_notice_url: 'https://monitor.test/#/privacy' });
  same('the privacy notice is linked', json(await get('/api/vocabulary', { at: on })).data.links.privacy, 'https://monitor.test/#/privacy');
  same('... and has what the operator says', json(await get('/api/privacy', { at: on })), {
    operator: 'Ada Example', address: 'Street 1, 12345 City', email: 'privacy@monitor.test', officer: null, authority: 'Authority', hosting: null,
    mail: { provider: 'Mail Ltd', logDays: 31 }, transfer: { en: 'To the USA.', de: 'In die USA.' }, logDays: 30, accessLogDays: null,
  });
  check('... only on the host name of the site', (await get('/api/privacy', { at: on, host: 'mirror.test' })).status === 404);
  check('not under /api of the service', (await ask('GET', '', { host: 'mirror.test' })).status === 404);
  const bad = await ask('POST', '', { json: { channel: 'email', email: 'nobody', filter: { identifier: 'x' } } });
  check('an error with a message', bad.status === 400 && typeof json(bad).message === 'string');
  check('subscribed', (await ask('POST', '', { json: { channel: 'email', email: 'ada@mail.example', filter: { credentialMeta: ['urn:new'] } } })).status === 202);
  for (let i = 0; !mails.mails.length && i < 100; i++) await new Promise((r) => setTimeout(r, 20));
  const link = (mail, purpose) => mail.links.map((l) => new RegExp(`^https://monitor\\.test/#/${purpose}/([^/?]+)\\?token=(.+)$`).exec(l)).find(Boolean) ?? [];
  const [, id, token] = link(mails.mails[0], 'confirm');
  check('... and names the privacy notice', mails.mails[0].links.includes('https://monitor.test/#/privacy'));
  check('the mail leads to the monitor', !!token && !mails.mails[0].raw.includes('/ui#'), mails.mails[0].text);
  check('confirmed', (await ask('POST', `/${id}/confirm`, { token: decodeURIComponent(token) })).status === 200);
  hub.publish([wrp(1, [use('u1', [sd(PID)])]), wrp(2, [use('u2', [sd(PID, ['family_name'])]), use('u3', [sd('urn:new')])])]);
  await on.get(SyncService).syncNow();
  await on.get(DeliveryService).run();
  const note = mails.mails[1];
  const [, unId, unToken] = note ? link(note, 'unsubscribe') : [];
  check('the news does too: party and unsubscribing', !!unToken && note.links.includes('https://monitor.test/#/rp/id-2') && !note.raw.includes('/ui'), note?.text);
  check('... and mail programs unsubscribe at the service', note.headers['List-Unsubscribe'].startsWith('<http://mirror.test/x/subscriptions/'));
  const entry = (await get('/api/attestation-requests.atom', { at: on })).body.toString();
  check('... as do the entries of the feed', entry.includes('href="https://monitor.test/#/rp/id-2"'), entry);
  check('unsubscribed', (await ask('POST', `/${unId}/unsubscribe`, { token: decodeURIComponent(unToken) })).status === 204 && (await ask('POST', `/${unId}/unsubscribe`, { token: decodeURIComponent(unToken) })).status === 404);
  same('methods', await Promise.all([['PUT', ''], ['DELETE', ''], ['POST', '/x/y'], ['GET', '/x']].map(async ([m, p]) => (await ask(m, p)).status)), [405, 404, 405, 404]);
  check('other websites cannot subscribe their visitors', !(await get('/api/subscriptions', { at: on, method: 'OPTIONS', origin: 'https://other.example', 'access-control-request-method': 'POST' })).headers['access-control-allow-origin']);
  const { SubscriptionsService } = require('../dist/notify/subscriptions.service.js');
  same('addresses are not kept in memory longer than they count', [0, 25].map((h) => on.get(SubscriptionsService).forgetOld(Date.now() + h * 3_600_000)), [1, 0]);
  await on.close();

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

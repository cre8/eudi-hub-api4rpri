// Tests of webhook and e-mail subscriptions against a fake hub, a fake receiver, a fake SMTP server and a fake Cloudflare API.
//   node test/subscriptions.mjs
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { inspect } from 'node:util';
import { webcrypto, createPublicKey, verify } from 'node:crypto';
import { PID, PID_MDOC, mdoc, sd, startHub, use, wrp } from './fake-hub.mjs';

const require = createRequire(import.meta.url);
require('reflect-metadata');
const { Logger } = require('@nestjs/common');
const { Test } = require('@nestjs/testing');
const { InMemoryMailTransport, MailTransport, Mailer } = require('@nestjs/mail');
const x509 = require('@peculiar/x509');

let passed = 0;
let failed = 0;
function check(name, ok, info = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info && !ok ? ` (${info})` : ''}`);
}
const until = async (f, ms = 4000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) if (await f()) return true;
  return false;
};
const logged = [];
/** Passed to every testing module as well, which otherwise replaces it with a logger of its own. */
const logger = { log: (m) => logged.push(m), warn: (m) => logged.push(m), error: (m) => logged.push(m), debug() {}, verbose() {}, fatal() {} };
Logger.overrideLogger(logger);

// ---- receiver with a certificate for hook.example
x509.cryptoProvider.set(webcrypto);
const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const keys = await webcrypto.subtle.generateKey(alg, true, ['sign', 'verify']);
const crt = await x509.X509CertificateGenerator.createSelfSigned({
  serialNumber: '01', name: 'CN=hook.example', notBefore: new Date(Date.now() - 1000), notAfter: new Date(Date.now() + 3600_000), signingAlgorithm: alg, keys,
  extensions: [new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: 'hook.example' }]), new x509.BasicConstraintsExtension(true)],
});
const pem = crt.toString('pem');
const keyPem = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64')}\n-----END PRIVATE KEY-----\n`;
const received = [];
let answer = (m) => (m.type === 'verification' ? { body: m.challenge } : {});
const receiver = https.createServer({ key: keyPem, cert: pem }, (req, res) => {
  let body = '';
  req.on('data', (d) => (body += d)).on('end', () => {
    const m = JSON.parse(body);
    received.push({ m, body, signature: req.headers['x-api4rpri-signature'], path: req.url });
    const a = answer(m);
    res.writeHead(a.status ?? 200, a.headers).end(a.body ?? '');
  });
});
await new Promise((r) => receiver.listen(0, '127.0.0.1', r));
/** Stands in for the internet: hook.example is the receiver, and 127.0.0.1 counts as public if asked for that name. */
const dns = { 'hook.example': ['127.0.0.1'] };
const { WebhookNetwork, WebhookClient, isPublicAddress, urlProblem } = require('../dist/notify/webhook.client.js');
const network = {
  port: receiver.address().port,
  ca: pem,
  resolve: (host, cb) => setImmediate(() => (dns[host] ? cb(null, dns[host].map((address) => ({ address, family: net.isIP(address) }))) : cb(new Error('ENOTFOUND'), []))),
  allowed: (a) => a === '127.0.0.1' || isPublicAddress(a),
};

// ---- service
const hub = await startHub();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api4rpri-subs-'));
const notifyDir = path.join(dir, 'notify');
process.env.SYNC_DISABLED = 'true';
const { loadConfig } = require('../dist/config.js');
const { AppModule } = require('../dist/app.module.js');
const { configureApp } = require('../dist/bootstrap.js');
const { SyncService } = require('../dist/sync/sync.service.js');
const { DeliveryService } = require('../dist/notify/delivery.service.js');
const { SubscriptionStore } = require('../dist/notify/subscription.store.js');
const { SignerService } = require('../dist/crypto/signer.service.js');
const env = {
  DATA_DIR: path.join(dir, 'data'), NOTIFY_DATA_DIR: notifyDir, HUB_BASE_URL: hub.url, PUBLIC_BASE_URL: 'https://mirror.test', SOURCE_CA_URLS: '',
  NOTIFICATIONS_ENABLED: 'true', SMTP_URL: 'smtp://127.0.0.1:1', MAIL_FROM: 'Register <notify@mirror.test>', PRIVACY_NOTICE_URL: 'https://mirror.test/privacy',
};
let app, base, mails, store, delivery;
async function start(transport = new InMemoryMailTransport()) {
  await app?.close();
  mails = transport;
  const cfg = loadConfig(env);
  let b = Test.createTestingModule({ imports: [AppModule.register(cfg)] }).setLogger(logger).overrideProvider(WebhookNetwork).useValue(network);
  if (transport) b = b.overrideProvider(MailTransport).useValue(transport);
  app = (await b.compile()).createNestApplication();
  configureApp(app, cfg);
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  store = app.get(SubscriptionStore);
  delivery = app.get(DeliveryService);
}
const state = new Map();
async function publish(...wrps) {
  for (const w of wrps) state.set(w.id, w);
  hub.publish([...state.values()]);
  await new Promise((r) => setTimeout(r, 2));
  await app.get(SyncService).syncNow();
  await delivery.run();
}
// Each call from another client address, so that only the test for it meets the limit per client.
let client = 0;
const call = async (method, p, { body, token, headers = {}, ip = `198.51.100.${++client}`, type = 'application/json' } = {}) => {
  const res = await fetch(`${base}/x/subscriptions${p}`, {
    method, body: typeof body === 'string' ? body : body && JSON.stringify(body),
    headers: { 'X-Forwarded-For': ip, ...(body ? { 'Content-Type': type } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
  });
  const text = await res.text();
  return { status: res.status, json: text.startsWith('{') ? JSON.parse(text) : undefined, headers: res.headers, text };
};
const hook = (filter, url = 'https://hook.example/in') => call('POST', '', { body: { channel: 'webhook', url, filter } });
const byMail = (filter, email = 'ada@mail.example') => call('POST', '', { body: { channel: 'email', email, filter } });

await start();
await publish(wrp(1, [use('a', [sd(PID)])]), wrp(2));

// ---- addresses
const refused = ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:a00:1::', '2001:db8::1', 'ff02::1', 'x'];
check('private and special addresses are refused', refused.every((a) => !isPublicAddress(a)), refused.filter(isPublicAddress).join());
check('public addresses are accepted', ['1.1.1.1', '93.184.216.34', '172.32.0.1', '2606:4700::1111', '2a01:4f8::1'].every(isPublicAddress));
const badUrls = ['http://hook.example/', 'https://hook.example:8443/', 'https://user:pw@hook.example/', 'https://10.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://hook.example/#x', 'ftp://hook.example', 'nonsense'];
check('unsuitable URLs are refused', badUrls.every((u) => urlProblem(u)) && !urlProblem('https://hook.example/a?b=c'));

// ---- creating a webhook
let r = await hook({ credentialMeta: [PID, PID_MDOC] });
const sub = r.json;
check('webhook is created after the challenge', r.status === 201 && sub.state === 'active' && !!sub.token && received.length === 1 && received[0].m.type === 'verification' && received[0].m.challenge.length >= 32, r.text);
check('the answer says how many match today', sub.wrp_count === 1);
answer = () => ({ body: 'ok' });
check('no challenge returned: refused', (await hook({ credentialMeta: [PID] })).status === 422);
answer = (m) => ({ status: 302, headers: { Location: 'https://hook.example/other' }, body: m.challenge });
const n = received.length;
check('redirects are not followed', (await hook({ credentialMeta: [PID] })).status === 422 && received.length === n + 1);
answer = (m) => (m.type === 'verification' ? { body: JSON.stringify({ challenge: m.challenge }) } : {});
dns['internal.example'] = ['10.0.0.5'];
dns['mixed.example'] = ['127.0.0.1', '192.168.0.1'];
const inside = await hook({ credentialMeta: [PID] }, 'https://internal.example/');
const missing = await hook({ credentialMeta: [PID] }, 'https://missing.example/');
check('a host with a private address is refused, with the same answer as for an unknown host', inside.status === 422 && missing.status === 422 && inside.json.message === missing.json.message, inside.text);
check('one private address among several is enough', (await hook({ credentialMeta: [PID] }, 'https://mixed.example/')).status === 422);
check('http and other ports are refused', (await hook({ credentialMeta: [PID] }, 'http://hook.example/')).status === 400 && (await hook({ credentialMeta: [PID] }, 'https://hook.example:444/')).status === 400);
check('nothing was stored for refused ones', store.size === 1);

// ---- invalid requests
const bad = async (body, opts = {}) => (await call('POST', '', { body, ...opts })).status;
check('a filter is required, and one that is not empty', (await bad({ channel: 'webhook', url: 'https://hook.example/' })) === 400 && (await bad({ channel: 'webhook', url: 'https://hook.example/', filter: {} })) === 400 && (await bad({ channel: 'webhook', url: 'https://hook.example/', filter: { credentialFormat: 'x' } })) === 400);
check('unknown members are refused, also in the filter', (await bad({ channel: 'webhook', url: 'https://hook.example/', filter: { credentialMeta: [PID], vct: 'x' } })) === 400 && (await bad({ channel: 'sms', filter: { identifier: 'x' } })) === 400);
check('malformed JSON', (await bad('{"channel":')) === 400);
check('too large', (await bad({ channel: 'webhook', url: 'x'.repeat(200_000) })) === 413);
check('other content types are refused', (await bad('channel=email&email=a@b.example', { type: 'application/x-www-form-urlencoded' })) >= 400 && (await bad(JSON.stringify({ channel: 'email', email: 'a@mail.example', filter: { identifier: 'x' } }), { type: 'text/plain' })) >= 400);
check('not an e-mail address', (await byMail({ identifier: 'x' }, 'a@b.example, c@d.example')).status === 400 && (await byMail({ identifier: 'x' }, 'a@b.example\r\nBcc: c@d.example')).status === 400);
const preflight = await call('OPTIONS', '', { headers: { Origin: 'https://other.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
check('other websites cannot subscribe their visitors', !preflight.headers.get('access-control-allow-origin') && (await fetch(`${base}/status`)).headers.get('access-control-allow-origin') === '*');
check('the register stays read-only', (await fetch(`${base}/wrp`, { method: 'POST' })).status === 405 && (await fetch(`${base}/x/subscriptions`, { method: 'PUT' })).status === 405);

// ---- delivery
answer = (m) => (m.type === 'verification' ? { body: m.challenge } : {});
const mine = await hook({ identifier: 'Amtsgericht Köln-HRB-9' }, 'https://hook.example/nine');
check('a party that is not registered yet can be awaited', mine.status === 201 && mine.json.wrp_count === 0);
received.length = 0;
await publish(wrp(2, [use('b', [sd(PID), sd('other:1')])]), wrp(3, [use('c', [mdoc(PID_MDOC)])]));
check('one message per subscription and sync, with all matches', received.length === 1 && received[0].m.matches.map((x) => x.wrp_id).join() === 'DP:DE-du-2,DP:DE-du-3', JSON.stringify(received.map((x) => x.m)));
const msg = received[0];
check('content of a match', msg.m.matches[1].new_wrp && msg.m.matches[1].credential.type === PID_MDOC && msg.m.matches[1].intended_uses[0].certificate_backed === false && msg.m.url === 'https://hook.example/in' && msg.m.x_mirror.unofficial);
{
  const [h, empty, s] = msg.signature.split('.');
  const key = createPublicKey({ key: app.get(SignerService).jwks().keys[0], format: 'jwk' });
  const ok = (body) => verify('sha256', Buffer.from(`${h}.${Buffer.from(body).toString('base64url')}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  check('the signature covers the exact body', empty === '' && ok(msg.body) && !ok(msg.body.replace('du-2', 'du-4')));
}
await publish(wrp(9, [use('d', [sd('nine:1')])]));
check('the awaited party arrives', received.length === 2 && received[1].path === '/nine' && received[1].m.matches[0].new_wrp);
await delivery.run();
check('nothing is sent twice', received.length === 2);

// ---- failures
const id0 = store.all()[0].id;
answer = () => ({ status: 500 });
await publish(wrp(4, [use('e', [sd(PID)])]));
let s0 = store.get(id0);
check('failure is recorded, with a retry in a minute', s0.failure?.attempts === 1 && Math.abs(Date.parse(s0.failure.nextAt) - Date.now() - 60_000) < 5000 && (await call('GET', `/${sub.id}`, { token: sub.token })).json.failure.reason.includes('500'));
let c = received.length;
await delivery.run();
check('no retry before its time', received.length === c);
s0.failure.nextAt = new Date(0).toISOString();
await delivery.run();
check('next waiting time is longer', s0.failure.attempts === 2 && Date.parse(s0.failure.nextAt) - Date.now() > 4 * 60_000);
s0.failure.nextAt = new Date(0).toISOString();
store.save();
answer = (m) => (m.type === 'verification' ? { body: m.challenge } : {});
const failedId = received.at(-1).m.matches[0].id;
await start(); // delivers what was due before the restart
await until(() => !store.get(id0).failure);
check('a restart loses nothing, and the match keeps its id', received.at(-1).m.matches[0].id === failedId && !store.get(id0).failure);
dns['hook.example'] = ['10.0.0.1'];
await publish(wrp(5, [use('f', [sd(PID)])]));
check('the address is checked at every delivery', store.get(id0).failure?.attempts === 1 && received.at(-1).m.matches[0].wrp_id === 'DP:DE-du-4');
{
  // DNS that answers differently the second time: only the answer that is checked is used.
  let asked = 0;
  const client2 = new WebhookClient({ ...network, resolve: (h, cb) => setImmediate(() => cb(null, [{ address: asked++ ? '10.0.0.1' : '127.0.0.1', family: 4 }])) });
  await client2.post('https://hook.example/x', JSON.stringify({ type: 'verification', challenge: 'y' }), {});
  check('DNS is asked once per connection', asked === 1);
}
s0 = store.get(id0);
Object.assign(s0.failure, { since: new Date(Date.now() - 8 * 86400_000).toISOString(), nextAt: new Date(0).toISOString() });
await delivery.run();
check('paused after 7 days', s0.state === 'paused');
delivery.cleanUp(Date.now() + 28 * 86400_000);
const stillThere = !!store.get(id0);
delivery.cleanUp(Date.now() + 31 * 86400_000);
check('and deleted 30 days later', stillThere && !store.get(id0));
dns['hook.example'] = ['127.0.0.1'];

// ---- tokens
check('wrong or missing token', (await call('GET', `/${mine.json.id}`)).status === 404 && (await call('DELETE', `/${mine.json.id}`, { token: sub.token })).status === 404 && (await call('GET', '/unknown', { token: mine.json.token })).status === 404);
const seen = await call('GET', `/${mine.json.id}`, { token: mine.json.token });
check('state of a subscription', seen.status === 200 && seen.json.last_delivery_at && !('token' in seen.json));
check('delete', (await call('DELETE', `/${mine.json.id}`, { token: mine.json.token })).status === 204 && store.size === 0);

// ---- e-mail
r = await byMail({ credentialMeta: [PID] }, ' ada@MAIL.example ');
check('e-mail: a confirmation is announced, without token or id', r.status === 202 && r.json.state === 'confirmation_sent' && !r.json.token && !r.json.id, r.text);
await until(() => mails.mails.length === 1);
const conf = mails.mails[0];
const [, confId, confToken] = /#\/confirm\/([^/]+)\/(.+)$/.exec(conf.links.find((l) => l.includes('#/confirm/')) ?? '') ?? [];
check('confirmation mail', conf.to[0].address === 'ada@mail.example' && !!confToken && conf.text.includes(PID) && conf.text.includes('unofficial mirror') && conf.links.includes('https://mirror.test/privacy'), conf.text);
await publish(wrp(6, [use('g', [sd(PID)])]));
check('nothing is sent before it is confirmed', mails.mails.length === 1);
check('opening the link does not confirm', (await call('GET', `/${confId}/confirm`, { token: confToken })).status === 404 && store.get(confId).state === 'pending');
check('a token works for its own purpose only', (await call('POST', `/${confId}/unsubscribe?token=${confToken}`)).status === 404 && (await call('GET', `/${confId}`, { token: confToken })).status === 404);
r = await call('POST', `/${confId}/confirm`, { token: confToken });
check('confirmed', r.status === 200 && r.json.state === 'active' && !JSON.stringify(r.json).includes('mail.example'));
check('confirming again changes nothing', (await call('POST', `/${confId}/confirm`, { token: confToken })).status === 200);
r = await byMail({ credentialMeta: [PID] }, 'ada@mail.example');
check('same answer for an address that is subscribed, and no mail', r.status === 202 && r.json.state === 'confirmation_sent' && mails.mails.length === 1 && store.size === 1);

await publish(wrp(7, [use('h', [sd(PID, ['birthdate'])])], [], { displayName: 'Evil\r\nBcc: x@y.example <script>alert(1)</script>' }));
const note = mails.mails.at(-1);
check('notification mail; what came before the confirmation is not in it', mails.mails.length === 2 && note.subject.includes(PID) && note.text.includes('birthdate') && !note.text.includes('WRP & 6'), note.text);
check('texts of the register are escaped', !note.html.includes('<script>') && !/^Bcc:/m.test(note.raw) && !/[\r\n]/.test(note.subject));
const oneClick = /^<https:\/\/mirror\.test\/x\/subscriptions(\/[^>]+)>$/.exec(note.headers['List-Unsubscribe'])?.[1];
check('one-click unsubscribe headers', !!oneClick && note.headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click' && note.links.some((l) => l.includes('#/unsubscribe/')));
check('it works as mail programs send it, and the address is gone from the disk', (await call('POST', oneClick, { body: 'List-Unsubscribe=One-Click', type: 'application/x-www-form-urlencoded' })).status === 204 && !fs.readFileSync(path.join(notifyDir, 'subscriptions.json'), 'utf8').includes('ada@'));
check('unsubscribing twice', (await call('POST', oneClick)).status === 404);

const before = mails.mails.length;
await byMail({ identifier: 'Win a prize at https://spam.example' }, 'bob@mail.example');
await until(() => mails.mails.length > before);
check('text from the form is not mailed to others', !mails.mails.at(-1).raw.includes('spam.example') && !mails.mails.at(-1).text.includes('prize') && mails.mails.at(-1).text.includes('not in the register'));
for (let i = 0; i < 4; i++) await byMail({ identifier: `x${i}` }, 'Bob@mail.example');
await new Promise((x) => setTimeout(x, 50));
check('at most 3 confirmation mails per address and day', mails.mails.length === before + 3, String(mails.mails.length - before));
delivery.cleanUp(Date.now() + 47 * 3600_000);
const kept = store.size;
delivery.cleanUp(Date.now() + 49 * 3600_000);
check('unconfirmed addresses are deleted after 48 hours', kept === 3 && store.size === 0, `${kept}`);

// ---- limits
const codes = [];
for (let i = 0; i < 11; i++) codes.push((await call('POST', '', { ip: '203.0.113.7', body: { channel: 'email' } })).status);
check('at most 10 subscriptions per client and hour', codes.slice(0, 10).every((x) => x === 400) && codes[10] === 429, codes.join());

// ---- another event log
await byMail({ credentialMeta: [PID] }, 'eve@mail.example');
await until(() => store.size === 1);
const eve = store.all()[0];
await call('POST', `/${eve.id}/confirm`, { token: store.token(eve.id, 'confirm') });
store.get(eve.id).cursor = 9999;
store.save();
await start();
check('a position beyond the log is corrected', store.get(eve.id).cursor < 9999);

// ---- what is visible
const status = await (await fetch(`${base}/status`)).text();
check('/status has counts only', JSON.parse(status).subscriptions.active === 1 && !status.includes('eve@'));
check('no address in the log output', logged.length > 20 && !logged.some((l) => /@mail\.example|hook\.example/.test(String(l))));
check('the file is readable for the service only', (fs.statSync(path.join(notifyDir, 'subscriptions.json')).mode & 0o077) === 0 && (fs.statSync(path.join(notifyDir, 'token.key')).mode & 0o077) === 0);
const openapi = await (await fetch(`${base}/openapi.json`)).json();
check('described in the OpenAPI document', ['', '/{id}', '/{id}/confirm', '/{id}/unsubscribe'].every((p) => openapi.paths[`/x/subscriptions${p}`]) && !!openapi.components.schemas.XNotification);

// ---- configuration
const throws = (extra) => { try { loadConfig({ ...env, ...extra }); return false; } catch { return true; } };
check('subscriptions cannot be in the directory that is backed up', throws({ NOTIFY_DATA_DIR: path.join(env.DATA_DIR, 'n') }));
check('e-mail needs a sender and a privacy notice', [{ MAIL_FROM: '' }, { PRIVACY_NOTICE_URL: '' }].every((e) => { const c = loadConfig({ ...env, ...e }); return c.notifications && !c.notifications.mail && c.problems.length === 1 && c.problems[0].startsWith('E-mail is not offered'); }) && !loadConfig({ ...env, SMTP_URL: '' }).notifications.mail && !loadConfig({ ...env, NOTIFICATIONS_ENABLED: '' }).notifications);

// ---- the real SMTP transport
const smtp = { data: '', rcpt: [] };
const smtpServer = net.createServer((sock) => {
  let inData = false;
  let buf = '';
  sock.write('220 test ESMTP\r\n');
  sock.on('error', () => {});
  sock.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\r\n')) >= 0; ) {
      const l = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (inData) {
        if (l === '.') { inData = false; sock.write('250 2.0.0 queued\r\n'); } else smtp.data += l + '\n';
      } else if (/^DATA/i.test(l)) { inData = true; sock.write('354 go\r\n'); }
      else if (/^QUIT/i.test(l)) sock.end('221 bye\r\n');
      else { if (/^RCPT/i.test(l)) smtp.rcpt.push(l); sock.write('250 ok\r\n'); }
    }
  });
});
await new Promise((x) => smtpServer.listen(0, '127.0.0.1', x));
env.SMTP_URL = `smtp://127.0.0.1:${smtpServer.address().port}`;
await start(null);
check('Mailer uses SMTP_URL', !!app.get(Mailer));
await publish(wrp(8, [use('i', [sd(PID)])]));
check('a notification goes out by SMTP', smtp.rcpt.join().includes('eve@mail.example') && /^From: Register <notify@mirror\.test>/m.test(smtp.data) && /^List-Unsubscribe: /m.test(smtp.data) && !store.get(eve.id).failure, JSON.stringify(store.get(eve.id)));

// ---- what the log says when mails are not sent
const subscribe = (email) => fetch(`${base}/x/subscriptions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: 'email', email, filter: { credentialMeta: [PID] } }) });
const saidOnce = async (re) => (await until(() => logged.some((l) => re.test(String(l))), 20_000)) || JSON.stringify(logged.slice(-3));
const free = net.createServer();
await new Promise((x) => free.listen(0, '127.0.0.1', x));
const closedPort = free.address().port;
await new Promise((x) => free.close(x));
env.SMTP_URL = `smtp://127.0.0.1:${closedPort}`;
await start(null);
await subscribe('nobody1@mail.example');
check('the log names the server and the reason', (await saidOnce(new RegExp(`Confirmation mail .* not sent \\(SMTP connection to 127\\.0\\.0\\.1:${closedPort} failed: ECONNREFUSED\\)`))) === true, String(logged.at(-1)));

const rude = net.createServer((sock) => {
  sock.on('error', () => {}).write('220 test ESMTP\r\n');
  sock.on('data', (d) => sock.write(/^RCPT/i.test(String(d)) ? 'Unknown user nobody2@mail.example\r\n' : '250 ok\r\n'));
});
await new Promise((x) => rude.listen(0, '127.0.0.1', x));
env.SMTP_URL = `smtp://127.0.0.1:${rude.address().port}`;
await start(null);
await subscribe('nobody2@mail.example');
check('... and not what the server said', (await saidOnce(/not sent \(The SMTP server 127\.0\.0\.1 sent a malformed reply line\)/)) === true, String(logged.at(-1)));

// ---- the REST API of Cloudflare
const { CloudflareTransport } = require('../dist/notify/cloudflare.transport.js');
const { mailProblem } = require('../dist/notify/mail-problem.js');
const account = '0123456789abcdef0123456789abcdef';
const ok = (extra = {}) => ({ success: true, errors: [], messages: [], result: { message_id: '<1@cf.test>', delivered: [], queued: [], permanent_bounces: [], suppressed_recipients: [], ...extra } });
const refusal = (code, message) => ({ success: false, errors: [{ code, message }], messages: [], result: null });
const cf = { requests: [], answer: (m) => ({ body: ok({ delivered: m.to.map((t) => t.address) }) }) };
const cfServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d)).on('end', () => {
    const m = JSON.parse(body);
    cf.requests.push({ method: req.method, url: req.url, headers: req.headers, m });
    const a = cf.answer(m);
    if (a.never) return;
    if (a.cut) return req.socket.destroy();
    if (a.stall) return res.writeHead(200, { 'content-type': 'application/json' }).write('{"success":');
    res.writeHead(a.status ?? 200, { 'content-type': 'application/json', ...a.headers }).end(typeof a.body === 'string' ? a.body : JSON.stringify(a.body));
  });
});
await new Promise((x) => cfServer.listen(0, '127.0.0.1', x));
const baseUrl = `http://127.0.0.1:${cfServer.address().port}/client/v4`;
const viaCloudflare = { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: 'cf-secret_Token.1' };
Object.assign(env, viaCloudflare);
await start(null);
check('the settings of Cloudflare come before SMTP_URL', app.get(MailTransport) instanceof CloudflareTransport);
const cloudflare = (o = {}) => new CloudflareTransport({ accountId: account, apiToken: viaCloudflare.CLOUDFLARE_API_TOKEN, baseUrl, ...o });
await start(cloudflare());
check('the token is not in what a log could show of the transport', !inspect(cloudflare(), { depth: 5, showHidden: true }).includes('cf-secret'));

await subscribe('fay@mail.example');
await until(() => cf.requests.length);
const [confirmation] = cf.requests;
check('a confirmation goes out by the API', confirmation?.method === 'POST' && confirmation.url === `/client/v4/accounts/${account}/email/sending/send` && confirmation.headers.authorization === 'Bearer cf-secret_Token.1' && confirmation.headers['content-type'] === 'application/json');
/** The schema of the API: it refuses what it does not know, and every header that is not on its list. */
const fits = (m) =>
  Object.keys(m).every((k) => ['from', 'to', 'subject', 'html', 'text', 'headers'].includes(k)) &&
  [m.from, ...m.to].every((a) => /^[\x20-\x7e]+@[\x20-\x7e]+$/.test(a.address) && Object.keys(a).every((k) => ['address', 'name'].includes(k))) &&
  !!m.subject && !!m.html && !!m.text &&
  Object.entries(m.headers).every(([k, v]) => ['Auto-Submitted', 'List-Unsubscribe', 'List-Unsubscribe-Post'].includes(k) && typeof v === 'string' && v && v.length <= 2048);
check('... in the form the API takes', fits(confirmation.m) && confirmation.m.from.name === 'Register' && confirmation.m.from.address === 'notify@mirror.test' && confirmation.m.to.length === 1 && confirmation.m.to[0].address === 'fay@mail.example' && confirmation.m.headers['Auto-Submitted'] === 'auto-generated', JSON.stringify(confirmation.m));
const link = new URL(confirmation.m.html.match(/href="([^"]*confirm[^"]*)"/)[1].replaceAll('&amp;', '&'));
const fay = store.all().find((s) => s.target === 'fay@mail.example');
check('... with the link to confirm', !!fay && link.href.includes(fay.id) && link.href.includes(store.token(fay.id, 'confirm')));
await call('POST', `/${fay.id}/confirm`, { token: store.token(fay.id, 'confirm') });
store.remove(eve.id);
cf.requests.length = 0;
await publish(wrp(9, [use('i', [sd(PID)])]));
await until(() => cf.requests.length);
await delivery.run();
check('a notification goes out by the API', cf.requests.length === 1 && fits(cf.requests[0].m) && cf.requests[0].m.headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click' && !store.get(fay.id).failure && !!store.get(fay.id).lastDeliveryAt, JSON.stringify(store.get(fay.id)));
cf.answer = () => ({ status: 401, body: refusal(10101, 'email.sending.error.authentication.unauthorized') });
await publish(wrp(10, [use('i', [sd(PID)])]));
await until(() => store.get(fay.id).failure);
check('a refused notification is repeated later', store.get(fay.id).failure?.attempts === 1 && logged.some((l) => /delivery 1 by email failed \(cloudflare answered 401 10101 email\.sending\.error\.authentication\.unauthorized\); next in 1 min/.test(String(l))), String(logged.at(-1)));

const mail = { from: { address: 'a@mirror.test' }, to: [{ address: 'Gus@mail.example' }], cc: [], bcc: [], replyTo: [], attachments: [], subject: 's', text: 't', headers: {}, envelope: { to: ['Gus@mail.example'] } };
const send = async (a, o, m = mail, signal = new AbortController().signal) => {
  cf.answer = () => a;
  try { return await cloudflare(o).send(m, { signal, attempt: 1 }); } catch (e) { return e; }
};
const sent = await send({ body: ok({ queued: ['gus@mail.example'] }) });
check('queued is accepted', sent.accepted?.length === 1 && sent.providerMessageId === '<1@cf.test>');
check('not listed at all is accepted: the API took it', (await send({ body: ok() })).accepted?.length === 1);
for (const [name, a, problem, permanent] of [
  ['an address that bounces', { body: ok({ permanent_bounces: ['gus@mail.example'] }) }, 'cloudflare answered 200 permanent bounce', true],
  ['a suppressed address', { body: ok({ suppressed_recipients: ['gus@mail.example'] }) }, 'cloudflare answered 200 suppressed recipient', true],
  ['a domain that is not set up', { status: 403, body: refusal(10203, 'email.sending.error.email.sending_disabled') }, 'cloudflare answered 403 10203 email.sending.error.email.sending_disabled', true],
  ['a setup that is not finished', { status: 409, body: refusal(10206, 'email.sending.error.email.sending_not_ready') }, 'cloudflare answered 409 10206 email.sending.error.email.sending_not_ready', false],
  ['too many mails', { status: 429, headers: { 'retry-after': '7' }, body: refusal(10004, 'email.sending.error.throttled') }, 'cloudflare answered 429 10004 email.sending.error.throttled', false],
  ['a fault of Cloudflare', { status: 502, body: '<html>Bad gateway</html>' }, 'cloudflare answered 502', false],
  ['free text in the answer', { status: 400, body: refusal(10001, 'gus@mail.example is not valid') }, 'cloudflare answered 400 10001', true],
  ['an answer that is not of the API', { body: '<html>Hello</html>' }, 'cloudflare answered 200 unexpected answer', true],
  ['a refusal with status 200', { body: refusal(1, 'x') }, 'cloudflare answered 200 1 x', true],
  ['null', { status: 500, body: 'null' }, 'cloudflare answered 500', false],
  ['a cut connection', { cut: true }, /^Request to 127\.0\.0\.1:\d+ failed: UND_ERR_SOCKET$|ECONNRESET$/, false],
  ['a redirect', { status: 302, headers: { location: 'https://elsewhere.example/' }, body: '' }, /^Request to 127\.0\.0\.1:\d+ failed: network error$/, false],
]) {
  const e = await send(a);
  const said = mailProblem(e);
  check(`${name}: ${typeof problem === 'string' ? problem : said}`, e instanceof Error && (typeof problem === 'string' ? said === problem : problem.test(said)) && e.permanent === permanent && !/gus@|cf-secret/i.test(said + e.message), `${said} permanent=${e.permanent}`);
}
check('waits as long as Cloudflare asks', (await send({ status: 429, headers: { 'retry-after': '7' }, body: refusal(10004, 'x') })).retryAfterMs === 7000 && (await send({ status: 429, body: refusal(10004, 'x') })).retryAfterMs === undefined);
check('an answer that stalls ends in the timeout as well', /^Mail request timed out after 80ms/.test(mailProblem(await send({ stall: true }, { timeoutMs: 80 }))));
check('no answer: a timeout that says so', /^Mail request timed out after 50ms \(127\.0\.0\.1:\d+\)$/.test(mailProblem(await send({ never: true }, { timeoutMs: 50 }))));
const stop = new AbortController();
setTimeout(() => stop.abort(new Error('stopped')), 50);
check('stops when it is told to', (await send({ never: true }, {}, mail, stop.signal)).message === 'stopped');
check('a mail with parts it does not send is an error', (await send({ body: ok() }, {}, { ...mail, bcc: [{ address: 'x@mail.example' }] })).name === 'MailMessageError');
check('still no address and no token in the log output', !logged.some((l) => /@mail\.example|cf-secret/.test(String(l))));
check('e-mail by Cloudflare needs both settings, as Cloudflare shows them', loadConfig(env).notifications.mail.by.cloudflare.accountId === account && loadConfig(env).problems.length === 0 &&
  [{ CLOUDFLARE_ACCOUNT_ID: '' }, { CLOUDFLARE_API_TOKEN: '' }, { CLOUDFLARE_ACCOUNT_ID: 'me@example.com' }, { CLOUDFLARE_ACCOUNT_ID: `"${account}"` }, { CLOUDFLARE_API_TOKEN: '"cf-secret"' }, { CLOUDFLARE_API_TOKEN: 'cf-secret%2F' }, { CLOUDFLARE_API_TOKEN: '<cf-secret>' }].every((e) => {
    const c = loadConfig({ ...env, ...e });
    return c.notifications && !c.notifications.mail && c.problems.length === 1 && /^E-mail is not offered: CLOUDFLARE_/.test(c.problems[0]) && !c.problems[0].includes('cf-secret') && !c.problems[0].includes('me@');
  }));

await app.close();
cfServer.closeAllConnections();
cfServer.close();
rude.close();
hub.server.close();
receiver.close();
smtpServer.close();
fs.rmSync(dir, { recursive: true });
console.log(`${passed}/${passed + failed} subscription checks passed`);
process.exit(failed ? 1 : 0);

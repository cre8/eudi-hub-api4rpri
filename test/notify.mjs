// Tests of the detection of new attestation requests (dist/notify) against a fake hub,
// and of the Atom feed over HTTP.
//   node test/notify.mjs
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { MDL, PID, PID_MDOC, cert, mdoc, sd, startHub, use, wrp } from './fake-hub.mjs';

const require = createRequire(import.meta.url);
require('reflect-metadata');
const { Logger } = require('@nestjs/common');
Logger.overrideLogger(false);
const { NestFactory } = require('@nestjs/core');

let passed = 0;
let failed = 0;
function check(name, ok, info = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info && !ok ? ` (${info})` : ''}`);
}

const hub = await startHub();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api4rpri-notify-'));
process.env.SYNC_DISABLED = 'true';
const cfg = require('../dist/config.js').loadConfig({ DATA_DIR: dir, HUB_BASE_URL: hub.url, PUBLIC_BASE_URL: 'http://mirror.test', SOURCE_CA_URLS: '' });
const { AppModule } = require('../dist/app.module.js');
const { configureApp } = require('../dist/bootstrap.js');
const { SyncService } = require('../dist/sync/sync.service.js');
const { EventLogService } = require('../dist/log/event-log.service.js');
const { AttestationRequestsService } = require('../dist/notify/attestation-requests.service.js');

let app, sync, requests, log, base;
async function start() {
  await app?.close();
  app = await NestFactory.create(AppModule.register(cfg));
  configureApp(app, cfg);
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  [sync, requests, log] = [SyncService, AttestationRequestsService, EventLogService].map((s) => app.get(s));
}
/** Publishes a snapshot, syncs, and returns what was newly found as "wrp type". */
const state = new Map();
async function publish(...wrps) {
  for (const w of wrps) state.set(w.id, w);
  hub.publish([...state.values()]);
  const before = requests.all().length;
  await new Promise((r) => setTimeout(r, 2)); // another publication time
  await sync.syncNow();
  if (sync.status().lastError) throw new Error(sync.status().lastError);
  return requests.all().slice(before);
}
const names = (rs) => rs.map((r) => `${r.wrpId.slice(9)} ${r.type}`).sort().join('; ');
const is = (name, rs, expected) => check(name, names(rs) === expected, `got "${names(rs)}"`);

await start();

// ---- what is not news
is('first sync: nothing is new', await publish(wrp(1, [use('a', [sd(PID)])], [cert(1, 'a', [sd(PID)])]), wrp(2)), '');
is('changed address: nothing is new', await publish(wrp(1, [use('a', [sd(PID)])], [cert(1, 'a', [sd(PID)])], { infoUris: ['https://new.example'] })), '');
is('renewed certificate: nothing is new', await publish(wrp(1, [use('a', [sd(PID)])], [cert(1, 'a', [sd(PID)]), cert(1, 'a', [sd(PID)], {}, 1)])), '');
is('further claims of a known type: nothing is new', await publish(wrp(1, [use('a', [sd(PID, ['given_name', 'address'])])])), '');

// ---- what is
let r = await publish(wrp(1, [use('a', [sd(PID)]), use('b', [mdoc(MDL)])], [cert(1, 'b', [mdoc(MDL)])]));
is('known WRP, new type', r, `1 ${MDL}`);
check('list and certificate of one sync give one request, certificate-backed', r.length === 1 && r[0].uses.length === 1 && r[0].uses[0].certificateBacked && !r[0].newWrp);
r = await publish(wrp(3, [use('c', [sd(PID, ['birthdate']), mdoc(PID_MDOC)])]));
is('new WRP: every type', r, `3 ${PID_MDOC}; 3 ${PID}`);
check('without certificate, and marked as new WRP', r.every((x) => x.newWrp && !x.uses[0].certificateBacked) && r.find((x) => x.type === PID).uses[0].claims.join() === 'birthdate');
is('certificate that follows later: nothing is new', await publish(wrp(3, [use('c', [sd(PID, ['birthdate']), mdoc(PID_MDOC)])], [cert(3, 'c', [sd(PID), mdoc(PID_MDOC)])])), '');
is('certificate only', await publish(wrp(2, [], [cert(2, 'd', [sd(PID)])])), `2 ${PID}`);
is('several vct values count one by one', await publish(wrp(4, [use('e', [sd(['x:1', 'x:2'])])])), '4 x:1; 4 x:2');
is('same type in another format is new', await publish(wrp(4, [use('e', [sd(['x:1', 'x:2']), mdoc('x:1')])])), '4 x:1');
is('type dropped', await publish(wrp(4, [use('e', [sd('x:1')])])), '');
is('and requested again: nothing is new', await publish(wrp(4, [use('e', [sd(['x:1', 'x:2'])])])), '');

// ---- what is not requested
is('revoked use and revoked certificate', await publish(wrp(5, [use('f', [sd(PID)], { revocationDate: '2026-01-02T00:00:00.000Z' })], [cert(5, 'f', [sd(PID)], { status: 'revoked', revokedAt: '2026-01-02T00:00:00.000Z' })])), '');
is('cancelled WRP', await publish(wrp(6, [use('g', [sd(PID)])], [], { status: 'cancelled' })), '');
is('requested once it is active', await publish(wrp(6, [use('g', [sd(PID)])])), `6 ${PID}`);

// ---- change of the mapping
const stateFile = path.join(dir, 'sync.json');
await app.close();
app = undefined;
fs.writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(stateFile, 'utf8')), mappingVersion: 1 }));
await start();
is('after a change of the mapping: nothing is new', await publish(wrp(1, [use('a', [sd('new:by:mapping')])])), '');
check('the events are marked in the sync state', sync.isRemap(log.head) && !sync.isRemap(log.head - 1));
is('the next sync reports again', await publish(wrp(1, [use('a', [sd('new:by:mapping'), sd('y:1')])])), '1 y:1');

// ---- restart
const before = JSON.stringify(requests.all());
await start();
check('a restart finds the same requests with the same ids', JSON.stringify(requests.all()) === before && new Set(requests.all().map((x) => x.id)).size === requests.all().length);

// ---- feed
const feed = async (q = '') => {
  const res = await fetch(`${base}/x/attestation-requests.atom${q}`);
  const text = await res.text();
  return { status: res.status, type: res.headers.get('content-type'), text, titles: [...text.matchAll(/<entry>\n<title>([^<]*)</g)].map((m) => m[1].replace(/&#38;/g, '&')) };
};
const all = await feed();
check('feed lists all requests, newest first', all.status === 200 && all.type.startsWith('application/atom+xml') && all.titles.length === requests.all().length && all.titles[0] === 'WRP & 1 requests y:1');
check('texts of the register are escaped', !all.text.includes('Purpose <') && all.text.includes('Purpose &#60;'));
const e = encodeURIComponent;
check('filter by type', (await feed(`?credentialMeta=${e(PID_MDOC)}`)).titles.join() === `WRP & 3 requests ${PID_MDOC}`);
check('several types: any of them', (await feed(`?credentialMeta=${e(PID_MDOC)}&credentialMeta=${e(MDL)}`)).titles.length === 2);
check('filter by wrpId', (await feed(`?identifier=${e('DP:DE-du-3')}`)).titles.length === 2);
check('filter by trade-register number', (await feed(`?identifier=${e('Amtsgericht Köln-HRB-3')}`)).titles.length === 2 && (await feed(`?identifier=${e('NTRDE-Amtsgericht Köln-HRB-3')}`)).titles.length === 2);
check('both filters: AND', (await feed(`?identifier=${e('DP:DE-du-3')}&credentialMeta=${e(PID)}`)).titles.length === 1);
check('filter by format', (await feed('?credentialMeta=x:1&credentialFormat=mso_mdoc')).titles.length === 1);
const none = await feed('?identifier=not-registered-yet');
check('no match: an empty feed', none.status === 200 && none.titles.length === 0 && none.text.includes('</feed>'));
for (const [name, q] of [['unknown', '?credentialmeta=x'], ['empty', '?credentialMeta='], ['repeated identifier', '?identifier=a&identifier=b'], ['more than 20 types', `?${'credentialMeta=x&'.repeat(21)}`]]) {
  const bad = await feed(q);
  check(`${name} parameter is refused`, bad.status === 400 && JSON.parse(bad.text).error === 'invalid_request', bad.text);
}

check('without NOTIFICATIONS_ENABLED the service is read-only', (await fetch(`${base}/x/subscriptions`, { method: 'POST' })).status === 405 && (await fetch(`${base}/x/subscriptions`)).status === 404);

await app.close();
hub.server.close();
fs.rmSync(dir, { recursive: true });
console.log(`${passed}/${passed + failed} notify checks passed`);
process.exit(failed ? 1 : 0);

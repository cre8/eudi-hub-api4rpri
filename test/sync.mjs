// Tests of the sync guards (dist/sync/sync.service.js) against a fake hub.
//   node test/sync.mjs
// A wrong event can never be removed from the log, so a bad hub answer must
// not become one.
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { mock } from 'node:test';

const require = createRequire(import.meta.url);
const { Logger } = require('@nestjs/common');
Logger.overrideLogger(false);
const { loadConfig } = require('../dist/config.js');
const { EventLogService } = require('../dist/log/event-log.service.js');
const { SignerService } = require('../dist/crypto/signer.service.js');
const { HubClient } = require('../dist/hub/hub.client.js');
const { SyncService } = require('../dist/sync/sync.service.js');
const { SourceTrustService } = require('../dist/hub/source-trust.service.js');
const { decodeJwsPayload, fingerprint } = require('../dist/common/util.js');
const { deriveRegister } = require('../dist/register/derive.js');

let passed = 0;
let failed = 0;
function check(name, ok, info = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
}

// ---- fake hub
const use = (id, createdAt) => ({ intendedUseId: id, status: 'active', purpose: [{ lang: 'en', value: `Use ${id}` }], privacyPolicy: null, createdAt, revocationDate: null, requestedCredentials: [] });
const wrp = (i, status = 'active') => ({
  id: `id-${i}`,
  displayName: `WRP ${i}`,
  legalNames: [`WRP ${i} GmbH`],
  country: 'DE',
  identifiers: [{ typeUri: 'http://data.eudi-hub.de/eudi/id/DatenuebermittlerPseudonymId', value: `du-${i}` }],
  infoUris: [],
  contact: { supportUris: [`https://wrp${i}.example/support`], emails: [], phones: [] },
  serviceDescriptions: [],
  entitlements: [],
  isPublicSectorBody: false,
  supervisoryAuthority: null,
  status,
  providedAttestations: [],
  intendedUses: [],
  certificates: [],
});
const idOf = (i) => `DP:DE-du-${i}`;
const range = (n) => Array.from({ length: n }, (_, i) => wrp(i));

/** A registration certificate of WRP i as the hub lists it (its signature is not checked here). */
const cert = (i, jti, extra = {}) => {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const encoded = `${part({ alg: 'ES256' })}.${part({ iat: 1767225600, exp: 1893456000, sub: idOf(i), jti })}.${part('signature')}`;
  return { certificateType: 'registration_certificate', status: 'valid', validFrom: '', validUntil: '', tokenId: jti, certificate: { mediaType: 'application/jwt', encoded }, ...extra };
};

/** What the fake hub serves: the list, its snapshot time, and optional faults. */
const hub = { wrps: [], syncedAt: null, total: undefined, body: undefined };
let snapNo = 0;
const publish = (wrps, extra = {}) => Object.assign(hub, { wrps, syncedAt: new Date(Date.UTC(2026, 0, ++snapNo)).toISOString(), total: undefined, body: undefined }, extra);

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const limit = Number(u.searchParams.get('limit'));
  const offset = Number(u.searchParams.get('offset'));
  res.setHeader('content-type', 'application/json');
  if (hub.body !== undefined) return res.end(hub.body);
  const etag = `"${hub.syncedAt}"`;
  if (hub.etags && req.headers['if-none-match'] === etag) return res.writeHead(304).end();
  if (hub.etags) res.setHeader('etag', etag);
  res.end(JSON.stringify({
    snapshot: { syncedAt: hub.syncedAt },
    data: hub.wrps.slice(offset, offset + limit),
    pagination: { offset, limit, total: hub.total ?? hub.wrps.length },
  }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

/** Configuration with a new data directory. */
const config = (env) => loadConfig({ DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'api4rpri-sync-')), HUB_BASE_URL: `http://127.0.0.1:${server.address().port}`, PUBLIC_BASE_URL: 'http://mirror.test', SOURCE_CA_URLS: '', ...env });
let cfg = config({});
const signer = new SignerService(cfg);
await signer.init();

/** A service instance on the data directory, as after a (re)start. */
function start() {
  const log = new EventLogService(cfg);
  log.init();
  const trust = new SourceTrustService(cfg);
  trust.init();
  const sync = new SyncService(cfg, new HubClient(cfg), log, signer, trust);
  sync.init();
  return { log, sync };
}
/** registration_status of the WRP's latest record, or undefined. */
function statusOf(log, wrpId) {
  const e = log.upTo(log.head).filter((x) => x.wrp_id === wrpId && x.event_type === 'registration_recorded').pop();
  return e && decodeJwsPayload(e.registration_record.encoded).registration_status;
}

let { log, sync } = start();

// 1. First snapshot: one record per WRP.
publish(range(120)); // more than one page
await sync.syncNow();
check('first snapshot records every WRP', log.head === 120 && !sync.status().lastError, `head ${log.head}`);

// 2. An empty answer is refused and changes nothing.
publish([]);
await sync.syncNow();
check('empty snapshot is refused', log.head === 120 && /refused/.test(sync.status().lastError ?? ''), sync.status().lastError);

// 3. A list that is shorter than its own total is refused.
publish(range(120).slice(0, 60), { total: 120 });
await sync.syncNow();
check('incomplete snapshot is refused', log.head === 120 && /incomplete/.test(sync.status().lastError ?? ''), sync.status().lastError);

// 4. An answer that is not a list page is refused.
publish(range(120), { body: '{"error":"maintenance"}' });
await sync.syncNow();
check('answer without a list is refused', log.head === 120 && !!sync.status().lastError, sync.status().lastError);

// 5. More absent WRPs than MAX_MISSING_PERCENT (10 % of 120 = 12) are refused.
publish(range(120).slice(13));
await sync.syncNow();
check('snapshot without 13 of 120 WRPs is refused', log.head === 120 && /refused/.test(sync.status().lastError ?? ''));

/** Restarts the service as if the WRP had been absent for that many hours. */
function absentFor(wrpId, hours) {
  const file = path.join(cfg.dataDir, 'sync.json');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  state.missing[wrpId].since = new Date(Date.now() - hours * 3600_000).toISOString();
  fs.writeFileSync(file, JSON.stringify(state));
  ({ log, sync } = start());
}

// 6. One absent WRP: cancelled only after three snapshots in a row and 48 hours.
const without0 = () => range(120).slice(1);
publish(without0());
await sync.syncNow();
check('absent from 1 snapshot: not cancelled', log.head === 120 && sync.status().missing?.[idOf(0)]?.snapshots === 1 && !sync.status().lastError);
await sync.syncNow(); // the same snapshot read again
check('the same snapshot read again is not counted twice', sync.status().missing?.[idOf(0)]?.snapshots === 1);
publish(without0());
await sync.syncNow();
check('absent from 2 snapshots: not cancelled', log.head === 120 && sync.status().missing?.[idOf(0)]?.snapshots === 2);
absentFor(idOf(0), 100);
await sync.syncNow(); // no new snapshot
check('absent for long, but from 2 snapshots only: not cancelled', log.head === 120 && sync.status().missing?.[idOf(0)]?.snapshots === 2 && !sync.status().lastError);
absentFor(idOf(0), 4);

// 7. The count survives a restart.
({ log, sync } = start());
check('absence count survives a restart', sync.status().missing?.[idOf(0)]?.snapshots === 2);
publish(without0());
await sync.syncNow();
check('absent from 3 snapshots within hours: not cancelled', log.head === 120 && sync.status().missing?.[idOf(0)]?.snapshots === 3);
absentFor(idOf(0), 47);
publish(without0());
await sync.syncNow();
check('absent for 47 hours: not cancelled', log.head === 120 && sync.status().missing?.[idOf(0)]?.snapshots === 4);
absentFor(idOf(0), 48);
publish(without0());
await sync.syncNow();
check('absent for 48 hours: recorded as cancelled', log.head === 121 && statusOf(log, idOf(0)) === 'cancelled' && !sync.status().missing);
publish(without0());
await sync.syncNow();
check('a cancelled WRP is not cancelled again', log.head === 121);

// 8. A WRP that comes back in time gets no event.
publish(range(120).slice(1).filter((w) => w.id !== 'id-5'));
await sync.syncNow();
publish(range(120).slice(1));
await sync.syncNow();
check('WRP back after 1 snapshot: no event, count cleared', log.head === 121 && !sync.status().missing && statusOf(log, idOf(5)) === 'active');

// 9. A status the mapping does not know is not a cancellation.
publish(range(120).slice(1).map((w) => (w.id === 'id-7' ? { ...w, status: 'under_review' } : w)));
await sync.syncNow();
check('unknown status of a registered WRP: status kept, no event', log.head === 121 && statusOf(log, idOf(7)) === 'active' && !sync.status().lastError);
publish([...range(120).slice(1), wrp(500, 'under_review')]);
await sync.syncNow();
check('new WRP with unknown status is not recorded', log.head === 121 && statusOf(log, idOf(500)) === undefined);
publish([...range(120).slice(1), wrp(500, 'active')]);
await sync.syncNow();
check('it is recorded once its status is known', log.head === 122 && statusOf(log, idOf(500)) === 'active');

// 10. Statuses the mapping knows still work.
publish([...range(120).slice(1).map((w) => (w.id === 'id-8' ? { ...w, status: 'suspended' } : w.id === 'id-9' ? { ...w, status: 'revoked' } : w)), wrp(500)]);
await sync.syncNow();
check('suspended and revoked are recorded', statusOf(log, idOf(8)) === 'suspended' && statusOf(log, idOf(9)) === 'cancelled' && log.head === 124);

// 11. Hub data without an element in the data model is kept in the record; a new order is not a change.
const withUses = (uses) => [...range(120).slice(1).map((w) => (w.id === 'id-20' ? { ...w, intendedUses: uses } : w.id === 'id-8' ? { ...w, status: 'suspended' } : w.id === 'id-9' ? { ...w, status: 'revoked' } : w)), wrp(500)];
publish(withUses([use('b', '2026-03-01T10:00:00.000Z'), use('a', '2026-02-01T10:00:00.000Z')]));
await sync.syncNow();
{
  const e = log.upTo(log.head).filter((x) => x.wrp_id === idOf(20)).pop();
  const src = decodeJwsPayload(e.registration_record.encoded).x_source;
  check('record carries the hub intended uses and dates (x_source)', log.head === 125 && src?.id === 'id-20' && src.intendedUses.map((u) => u.intendedUseId).join() === 'a,b' && src.intendedUses[0].createdAt === '2026-02-01T10:00:00.000Z');
  const w = deriveRegister(log.upTo(log.head), new Date().toISOString()).wrps.find((x) => x.wrpId === idOf(20));
  check('derived WRP: earliestKnownAt and intended uses without certificate', w.x_source?.earliestKnownAt === '2026-02-01T10:00:00.000Z' && w.x_source.intendedUses.length === 2 && w.x_source.intendedUses.every((u) => u.certificateBacked === false) && w.intendedUses.length === 0);
}
publish(withUses([use('a', '2026-02-01T10:00:00.000Z'), use('b', '2026-03-01T10:00:00.000Z')]));
await sync.syncNow();
check('the same intended uses in another order are not a change', log.head === 125);

// 12. Several snapshots within a few hours do not cancel: CANCEL_AFTER_HOURS (default 48) must have passed too.
const HOUR = 3_600_000;
const t0 = Date.now();
mock.timers.enable({ apis: ['Date'], now: t0 });
const at = (hours) => mock.timers.setTime(t0 + hours * HOUR);
cfg = config({});
check('CANCEL_AFTER_HOURS defaults to 48', cfg.cancelAfterHours === 48);
({ log, sync } = start());
hub.etags = true;
publish(range(3));
await sync.syncNow();
for (const h of [0, 2, 4, 6]) {
  at(h);
  publish(range(3).slice(1));
  await sync.syncNow();
}
check('absent from 4 snapshots within 6 hours: not cancelled', log.head === 3 && sync.status().missing?.[idOf(0)]?.snapshots === 4 && !sync.status().lastError);
({ log, sync } = start());
check('the time of the first absence survives a restart', sync.status().missing?.[idOf(0)]?.since === new Date(t0).toISOString());
at(47.9);
publish(range(3).slice(1));
await sync.syncNow();
check('not cancelled just before 48 hours', log.head === 3 && sync.status().missing?.[idOf(0)]?.snapshots === 5);
at(48);
await sync.syncNow(); // the hub would answer 304
check('cancelled after 48 hours, although the hub is unchanged since', log.head === 4 && statusOf(log, idOf(0)) === 'cancelled' && !sync.status().missing && !sync.status().lastError);
publish(range(3).slice(2));
await sync.syncNow();
at(48 + 72);
publish(range(3).slice(2));
await sync.syncNow();
check('absent for 72 hours but from 2 snapshots only: not cancelled', log.head === 4 && sync.status().missing?.[idOf(1)]?.snapshots === 2);
publish(range(3).slice(1));
await sync.syncNow();
publish(range(3).slice(2));
await sync.syncNow();
check('a WRP that came back starts again with count and time', log.head === 4 && sync.status().missing?.[idOf(1)]?.snapshots === 1 && sync.status().missing[idOf(1)].since === new Date(t0 + 120 * HOUR).toISOString());
mock.timers.reset();

// 13. Revocations: the hub's date and reason are in the record; only the status revoked is an event.
cfg = config({});
({ log, sync } = start());
const announced = { revokedAt: '2099-01-05T10:50:00+00:00', revocationReason: 'affiliationChanged' };
const broken = { ...cert(0, 'broken', announced), certificate: { mediaType: 'application/jwt', encoded: 'not a certificate' } };
const withCerts = (...certificates) => [{ ...wrp(0), certificates }, wrp(1)];
publish(withCerts(cert(0, 'b', announced), cert(0, 'a'), cert(0, 'c', announced), broken));
await sync.syncNow();
{
  const src = () => decodeJwsPayload(log.upTo(log.head).filter((x) => x.wrp_id === idOf(0) && x.event_type === 'registration_recorded').pop().registration_record.encoded).x_source;
  const derived = () => deriveRegister(log.upTo(log.head), new Date().toISOString()).wrps.find((x) => x.wrpId === idOf(0));
  const byToken = (id) => derived().certificates.find((c) => c.tokenId === id);
  const revokedEvents = () => log.upTo(log.head).filter((x) => x.event_type === 'certificate_revoked');
  const expected = ['b', 'c'].map((id) => ({ fingerprint: fingerprint(cert(0, id).certificate.encoded), revokedAt: '2099-01-05T10:50:00.000Z', reason: 'affiliationChanged' })).sort((x, y) => (x.fingerprint < y.fingerprint ? -1 : 1));
  check('unparseable certificate is skipped, the others are issued', log.head === 5 && !sync.status().lastError, `head ${log.head}`);
  check('record carries announced revocations with the raw reason, sorted', JSON.stringify(src().certificateRevocations) === JSON.stringify(expected));
  check('no member without revocations', !('certificateRevocations' in decodeJwsPayload(log.bySequence(2).registration_record.encoded).x_source));
  check('an announced revocation is not an event', revokedEvents().length === 0);
  const b = byToken('b');
  check('derived certificate: still valid, announcement in x_source', b.status === 'valid' && !('revokedAt' in b) && !('revocationReason' in b) && JSON.stringify(b.x_source) === JSON.stringify({ revokedAt: '2099-01-05T10:50:00.000Z', revocationReason: 'affiliationChanged' }));
  check('derived certificate without a revocation has no x_source; the WRP does not repeat the list', !('x_source' in byToken('a')) && !('certificateRevocations' in derived().x_source));

  publish(withCerts(cert(0, 'c', announced), cert(0, 'b', { ...announced, status: 'revoked' }), cert(0, 'a')));
  await sync.syncNow();
  check('the announced revocation takes effect: one event, no new record', log.head === 6 && revokedEvents().length === 1);
  const r = byToken('b');
  check('revoked certificate: Table 8 reason as before, raw reason in x_source', r.status === 'revoked' && r.revokedAt === '2099-01-05T10:50:00.000Z' && r.revocationReason === 'unspecified' && r.x_source.revocationReason === 'affiliationChanged');

  publish(withCerts(cert(0, 'c'), cert(0, 'b', { ...announced, status: 'revoked' }), cert(0, 'a')));
  await sync.syncNow();
  check('a withdrawn announcement is a new record', log.head === 7 && src().certificateRevocations.length === 1 && !('x_source' in byToken('c')));
}

// 14. A supervisory authority without contact data is not lost.
{
  const sa = (extra) => ({ legalNames: ['Authority'], country: 'DE', email: null, phone: null, uri: null, ...extra });
  publish([{ ...wrp(0), supervisoryAuthority: sa() }, { ...wrp(1), supervisoryAuthority: sa({ uri: 'https://authority.example' }) }]);
  await sync.syncNow();
  const [a, b] = deriveRegister(log.upTo(log.head), new Date().toISOString()).wrps;
  check('authority without contact data is in x_source', !a.supervisoryAuthority && JSON.stringify(a.x_source.supervisoryAuthority) === '{"name":"Authority","country":"DE"}');
  check('authority with contact data is where it was', b.supervisoryAuthority?.name === 'Authority' && !('supervisoryAuthority' in b.x_source));
}

// 15. Departures that were each accepted do not add up to a refusal while they wait for their cancellation.
mock.timers.enable({ apis: ['Date'], now: t0 });
cfg = config({}); // at most 5 of 55, cancelled after 48 hours
({ log, sync } = start());
{
  const refused = [];
  let left = 0;
  for (let h = 0; h <= 110; h += 2) {
    at(h);
    if (h === 6) left = 5;
    if (h === 52) left = 6;
    publish(range(55).slice(left));
    await sync.syncNow();
    if (sync.status().lastError) refused.push(`${h}: ${sync.status().lastError}`);
  }
  const cancelled = range(55).filter((_, i) => statusOf(log, idOf(i)) === 'cancelled').length;
  check('5 and later 1 of 55 WRPs leave: never refused, all recorded as cancelled', !refused.length && cancelled === 6 && !sync.status().missing, refused[0] ?? `${cancelled} cancelled`);
  publish(range(55).slice(10));
  await sync.syncNow();
  check('4 of the 49 left are absent: accepted', !sync.status().lastError && Object.keys(sync.status().missing).length === 4);
  publish([]);
  await sync.syncNow();
  check('... an empty list is refused', /refused: 45 of 49/.test(sync.status().lastError ?? ''), sync.status().lastError);
}
mock.timers.reset();

// 16. A batch that only adds what a new mapping knows is marked: the register has not changed.
{
  const offer = (id) => ({ id, format: 'dc+sd-jwt', meta: { vctValues: ['urn:example:pass'] }, createdAt: '2026-02-01T10:00:00.000Z' });
  const before = [{ ...wrp(0), providedAttestations: [offer('a')] }, wrp(1)];
  /** The log and state that the version before attestation ids and announced revocations left behind. */
  const earlierVersion = async () => {
    cfg = config({});
    ({ log, sync } = start());
    publish(before);
    await sync.syncNow();
    const file = path.join(cfg.dataDir, 'events.jsonl');
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => {
      const e = JSON.parse(l);
      const [head, , signature] = e.registration_record.encoded.split('.');
      const payload = decodeJwsPayload(e.registration_record.encoded);
      for (const p of payload.x_source.providedAttestations) delete p.id;
      e.registration_record.encoded = [head, Buffer.from(JSON.stringify(payload)).toString('base64url'), signature].join('.');
      return JSON.stringify(e) + '\n';
    });
    fs.writeFileSync(file, lines.join(''));
    fs.rmSync(path.join(cfg.dataDir, 'events.commit.json'));
    const state = path.join(cfg.dataDir, 'sync.json');
    fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, 'utf8')), mappingVersion: 2 }));
    ({ log, sync } = start());
  };
  const restating = () => sync.status().remaps.filter((r) => r.restates);
  await earlierVersion();
  publish([{ ...before[0], certificates: [] }, wrp(1)]);
  await sync.syncNow();
  check('a record that only gains members is marked as restated', log.head === 3 && JSON.stringify(restating()) === '[{"from":3,"to":3,"restates":true}]', JSON.stringify(sync.status().remaps));
  publish([{ ...before[0], displayName: 'New name' }, wrp(1)]);
  await sync.syncNow();
  check('... a later change is not, and the mark stays', log.head === 4 && restating().length === 1);
  await earlierVersion();
  publish([before[0], { ...wrp(1), displayName: 'New name' }]);
  await sync.syncNow();
  check('... nor a batch that also has a change of the register', log.head === 4 && sync.isRemap(3) && !restating().length);
}

server.close();
console.log(`${passed}/${passed + failed} sync checks passed`);
process.exit(failed ? 1 : 0);

// Tests of the sync guards (dist/sync/sync.service.js) against a fake hub.
//   node test/sync.mjs
// A wrong event can never be removed from the log, so a bad hub answer must
// not become one.
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Logger } = require('@nestjs/common');
Logger.overrideLogger(false);
const { loadConfig } = require('../dist/config.js');
const { EventLogService } = require('../dist/log/event-log.service.js');
const { SignerService } = require('../dist/crypto/signer.service.js');
const { HubClient } = require('../dist/hub/hub.client.js');
const { SyncService } = require('../dist/sync/sync.service.js');
const { SourceTrustService } = require('../dist/hub/source-trust.service.js');
const { decodeJwsPayload } = require('../dist/common/util.js');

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

/** What the fake hub serves: the list, its snapshot time, and optional faults. */
const hub = { wrps: [], syncedAt: null, total: undefined, body: undefined };
let snapNo = 0;
const publish = (wrps, extra = {}) => Object.assign(hub, { wrps, syncedAt: `2026-01-${String(++snapNo).padStart(2, '0')}T00:00:00.000Z`, total: undefined, body: undefined }, extra);

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const limit = Number(u.searchParams.get('limit'));
  const offset = Number(u.searchParams.get('offset'));
  res.setHeader('content-type', 'application/json');
  if (hub.body !== undefined) return res.end(hub.body);
  res.end(JSON.stringify({
    snapshot: { syncedAt: hub.syncedAt },
    data: hub.wrps.slice(offset, offset + limit),
    pagination: { offset, limit, total: hub.total ?? hub.wrps.length },
  }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api4rpri-sync-'));
const cfg = loadConfig({ DATA_DIR: dir, HUB_BASE_URL: `http://127.0.0.1:${server.address().port}`, PUBLIC_BASE_URL: 'http://mirror.test', SOURCE_CA_URLS: '' });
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
  const file = path.join(dir, 'sync.json');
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
  const { deriveRegister } = require('../dist/register/derive.js');
  const w = deriveRegister(log.upTo(log.head), new Date().toISOString()).wrps.find((x) => x.wrpId === idOf(20));
  check('derived WRP: earliestKnownAt and intended uses without certificate', w.x_source?.earliestKnownAt === '2026-02-01T10:00:00.000Z' && w.x_source.intendedUses.length === 2 && w.x_source.intendedUses.every((u) => u.certificateBacked === false) && w.intendedUses.length === 0);
}
publish(withUses([use('a', '2026-02-01T10:00:00.000Z'), use('b', '2026-03-01T10:00:00.000Z')]));
await sync.syncNow();
check('the same intended uses in another order are not a change', log.head === 125);

server.close();
console.log(`${passed}/${passed + failed} sync checks passed`);
process.exit(failed ? 1 : 0);

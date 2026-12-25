// Tests of the analysis resources (dist/analysis) against a fake hub.
//   node test/analysis.mjs
// First the rules on their own, then the history over several hub snapshots, then a
// running service: limits, paging, caching, bad parameters, and an empty log.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { Logger } = require('@nestjs/common');
Logger.overrideLogger(false);
const Ajv2020 = require('ajv/dist/2020').default;
const { loadConfig } = require('../dist/config.js');
const { EventLogService } = require('../dist/log/event-log.service.js');
const { SignerService } = require('../dist/crypto/signer.service.js');
const { HubClient } = require('../dist/hub/hub.client.js');
const { SourceTrustService } = require('../dist/hub/source-trust.service.js');
const { RegisterService } = require('../dist/register/register.service.js');
const { SyncService } = require('../dist/sync/sync.service.js');
const { AnalysisService } = require('../dist/analysis/analysis.service.js');
const { registeredParties } = require('../dist/analysis/adapter.js');
const { cleanType, familyOf } = require('../dist/analysis/aliases.js');
const { Analytics } = require('../dist/analysis/analytics.js');
const { categorize } = require('../dist/analysis/categories.js');
const { childrenOf, expandClaims, fieldCount, fieldGroup, fieldLabel } = require('../dist/analysis/fields.js');
const { RegisterHistory, detailChanges, registerEvents, revokedBy } = require('../dist/analysis/history.js');
const { parseClaim } = require('../dist/analysis/normalize.js');
const { changes, partiesChangedIn } = require('../dist/analysis/changes.js');
const { csv } = require('../dist/analysis/csv.js');
const { SearchIndex } = require('../dist/analysis/search.js');
const { ecosystem, overview } = require('../dist/analysis/stats.js');

let passed = 0;
let failed = 0;
function check(name, ok, info = '') {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`);
}
function same(name, actual, expected) {
  let info = '';
  try {
    assert.deepEqual(actual, expected);
  } catch (err) {
    info = err.message;
  }
  check(name, !info, info);
}

// ---- 1. Reading claims, types and purposes
const paths = (format, family, raw) => parseClaim(format, family, raw).map((c) => c.path);
{
  const [claim] = parseClaim('dc+sd-jwt', 'pid', ['address', 'postal_code']);
  check('a clean SD-JWT path is kept as is', claim.path === 'address/postal_code' && claim.repaired === false);
}
same('mdoc paths drop the namespace and use the SD-JWT name', [
  paths('mso_mdoc', 'pid', ['eu.europa.ec.eudi.pid.1', 'resident_city']),
  paths('mso_mdoc', 'pid', ['eu.europa.ec.eudi.pid.1', 'age_over_18']),
  paths('mso_mdoc', 'mdl', ['org.iso.18013.5.1', 'birth_date']),
], [['address/locality'], ['age_equal_or_over/18'], ['birth_date']]);
{
  const claims = parseClaim('dc+sd-jwt', 'pid', ['family_name birth_name birthdate age_equal_or_over', '12 age_equal_or_over', '16']);
  same('several names pasted into one segment become several fields', claims.map((c) => [c.path, c.repaired]), [
    ['family_name', true],
    ['birth_family_name', true],
    ['birthdate', true],
    ['age_equal_or_over/12', true],
    ['age_equal_or_over/16', true],
  ]);
}
same('a list of names registered as one path becomes several fields', paths('dc+sd-jwt', 'pid', ['family_name', 'given_name', 'birthdate', 'address.postal_code', 'address.street_address']), [
  'family_name',
  'given_name',
  'birthdate',
  'address/postal_code',
  'address/street_address',
]);
same('quotes and dots are repaired', [paths('dc+sd-jwt', 'pid', ['age_equal_or_over', '"18"']), paths('dc+sd-jwt', 'pid', ['address.postal_code'])], [['age_equal_or_over/18'], ['address/postal_code']]);
check('types are trimmed and grouped into families', cleanType('urn:eudi:pid:de:1"') === 'urn:eudi:pid:de:1' && familyOf('eu.europa.ec.eudi.pid.1') === 'pid' && familyOf('urn:example:unknown') === 'type:urn:example:unknown');
same('purposes fall into categories by keyword', [categorize(['Verification of Your Age of Majority']), categorize(['DEMO: to get your package'])], [['age'], ['other']]);
check('... and into several', categorize(['Identifizierung nach dem Geldwäschegesetz (GwG)']).includes('aml') && !categorize(['Sign up for an account']).includes('signature'));

// ---- 2. Counting and naming fields
same('a whole entry has its parts', [childrenOf('pid|place_of_birth'), childrenOf('pid|family_name')], [['pid|place_of_birth/locality'], undefined]);
{
  // The whole address and one of its parts reach the same four fields.
  const expanded = expandClaims(['pid|address', 'pid|address/postal_code', 'pid|family_name']);
  same('a whole entry counts as its parts', [...expanded].sort(), ['pid|address/country', 'pid|address/locality', 'pid|address/postal_code', 'pid|address/street_address', 'pid|family_name']);
  check('... in the number of fields too', fieldCount(expanded) === 5);
}
same('several age thresholds of one credential count once', [
  fieldCount(['pid|age_equal_or_over/16', 'pid|age_equal_or_over/18', 'pid|given_name']),
  fieldCount(['pid|age_equal_or_over/18']),
  fieldCount(['pid|age_equal_or_over/18', 'pid|age_birth_year']), // a year of birth is not a yes-or-no answer
], [2, 1, 2]);
same('fields get a plain name, unknown ones keep their path', [fieldLabel('pid|address/postal_code', 'de'), fieldLabel('pid|age_equal_or_over/18', 'en'), fieldLabel('x|some/new_field', 'en')], ['Postleitzahl', 'Aged 18 or over', 'some/new_field']);
same('fields have a topic', ['pid|family_name', 'pid|birthdate', 'pid|address/locality', 'pid|age_equal_or_over/18', 'x|y'].map(fieldGroup), ['name', 'birth', 'address', 'age', 'other']);
same('names of built-in members are ordinary field names', [paths('dc+sd-jwt', 'pid', ['constructor']), childrenOf('pid|toString'), childrenOf('constructor|name'), fieldLabel('pid|constructor', 'en')], [['constructor'], undefined, undefined, 'constructor']);

// ---- 3. Dated revocations
{
  const syncedAt = '2026-12-22T23:00:01.384Z';
  const cert = (revokedAt) => ({ kind: 'access_certificate', status: 'valid', validFrom: '2026-11-01T00:00:00.000Z', revokedAt, reason: 'affiliationChanged' });
  const events = registerEvents([{ id: 'rp', name: 'RP', uses: [], provides: [], certificates: ['2026-12-18T09:25:31.069Z', '2027-01-05T06:20:01.728Z', null].map(cert) }], syncedAt);
  same('a revocation dated after the sync is scheduled, not done', events.filter((e) => e.kind.startsWith('certificate-')).map((e) => [e.kind, e.at]), [
    ['certificate-revoked', '2026-12-18T09:25:31.069Z'],
    ['certificate-revocation-scheduled', '2027-01-05T06:20:01.728Z'],
  ]);
  same('a revocation at the sync time itself is in effect', [syncedAt, '2027-01-05T06:20:01.728Z', null].map((revokedAt) => revokedBy({ revokedAt }, syncedAt)), [true, false, false]);
}

// ---- 4. The graph of issuers and askers
{
  const party = (id, issues, asks) => ({
    id,
    name: id,
    entitlements: [],
    certificates: [],
    roles: { issuer: issues.length > 0, verifier: asks.length > 0 },
    provides: issues.map((family) => ({ family, type: family, format: 'dc+sd-jwt' })),
    uses: asks.map((family) => ({ credentials: [{ family, type: family, format: 'dc+sd-jwt', claims: [] }] })),
  });
  const graphOf = (...rps) => {
    const ids = new Set(rps.flatMap((r) => [...r.provides.map((p) => p.family), ...r.uses.flatMap((u) => u.credentials.map((c) => c.family))]));
    return ecosystem(new Analytics({ rps, families: [...ids, 'unused'].map((id) => ({ id, label: id, types: [id] })) }), '2026-12-22T00:00:00.000Z').graph;
  };
  const g = graphOf(party('issuer', ['pid'], []), party('shop', [], ['pid', 'pid']));
  same('connects issuers and askers to a credential, once per party', g.edges.map((e) => [g.parties[e.party].id, e.family, e.kind]), [['issuer', 'pid', 'issues'], ['shop', 'pid', 'asks']]);
  const u = graphOf(party('uni', ['student-id'], ['student-id']), party('idle', [], []));
  same('a party that issues and asks has both connections; one without credentials is unlinked', [u.edges.map((e) => e.kind), u.unlinked], [['issues', 'asks'], { total: 1, items: [{ id: 'idle', name: 'idle' }] }]);
  const vague = { ...party('vague', [], ['x']), uses: [{ credentials: [] }] };
  same('parties whose use names no credential come before those without a role', graphOf(party('idle', [], []), vague).unlinked.items.map((p) => p.id), ['vague', 'idle']);
  same('credentials nobody asks for come first', graphOf(party('shop', [], ['pid']), party('city', ['pass'], [])).edges.map((e) => e.family), ['pass', 'pid']);
  same('an empty register gives an empty graph', graphOf(), { parties: [], edges: [], hidden: 0, unlinked: { total: 0, items: [] } });
  const many = graphOf(...Array.from({ length: 230 }, (_, i) => party(`p${i}`, i % 23 === 0 ? ['pass'] : [], ['pid'])));
  check('a large graph keeps the 200 parties with the most connections', many.parties.length === 200 && many.hidden === 30 && many.edges.filter((e) => e.kind === 'issues').length === 10 && many.edges.every((e) => many.parties[e.party]));
}

// ---- fake hub
const text = (en, de) => [{ lang: 'en', value: en }, ...(de ? [{ lang: 'de', value: de }] : [])];
const PID = 'urn:eudi:pid:de:1';
const pid = (...claims) => ({ format: 'dc+sd-jwt', meta: { vctValues: [PID] }, claims: claims.map((c) => ({ path: c.split('/') })) });
const mdl = (...claims) => ({ format: 'mso_mdoc', meta: { doctypeValue: 'org.iso.18013.5.1.mDL' }, claims: claims.map((c) => ({ path: ['org.iso.18013.5.1', c] })) });
const use = (id, extra = {}) => ({ intendedUseId: id, status: 'valid', purpose: text(`Purpose ${id}`), privacyPolicy: 'https://example.org/privacy', createdAt: '2026-02-01T10:00:00.000Z', revocationDate: null, requestedCredentials: [pid('family_name')], ...extra });
const attestation = (id, extra = {}) => ({ id, format: 'dc+sd-jwt', meta: { vctValues: [`urn:example:${id}`] }, createdAt: '2026-02-02T10:00:00.000Z', ...extra });
const wrp = (i, extra = {}) => ({
  id: `id-${i}`,
  displayName: `Party ${i}`,
  legalNames: [`Party ${i} GmbH`],
  country: 'DE',
  identifiers: [{ typeUri: 'http://data.eudi-hub.de/eudi/id/DatenuebermittlerPseudonymId', value: `du-${i}` }],
  infoUris: [],
  contact: { supportUris: [`https://party${i}.example/support`], emails: [], phones: [] },
  serviceDescriptions: [],
  entitlements: ['https://uri.etsi.org/19475/Entitlement/Service_Provider'],
  isPublicSectorBody: false,
  supervisoryAuthority: null,
  status: 'active',
  providedAttestations: [],
  intendedUses: [],
  certificates: [],
  ...extra,
});
/** A registration certificate as the hub lists it (its signature is not checked here). */
const cert = (i, jti, extra = {}) => {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const encoded = `${part({ alg: 'ES256' })}.${part({ iat: Date.parse('2026-01-15T00:00:00Z') / 1000, exp: Date.parse('2027-01-15T00:00:00Z') / 1000, sub: `DP:DE-du-${i}`, jti })}.${part('signature')}`;
  return { certificateType: 'registration_certificate', status: 'valid', validFrom: '', validUntil: '', tokenId: jti, certificate: { mediaType: 'application/jwt', encoded }, ...extra };
};

const hub = { wrps: [], syncedAt: null };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const limit = Number(u.searchParams.get('limit'));
  const offset = Number(u.searchParams.get('offset'));
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ snapshot: { syncedAt: hub.syncedAt }, data: hub.wrps.slice(offset, offset + limit), pagination: { offset, limit, total: hub.wrps.length } }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const HUB = `http://127.0.0.1:${server.address().port}`;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'api4rpri-analysis-'));

// ---- 5. The history over several snapshots
{
  // A party that disappears is recorded as cancelled at once.
  const cfg = loadConfig({ DATA_DIR: tmp(), HUB_BASE_URL: HUB, PUBLIC_BASE_URL: 'http://mirror.test', SOURCE_CA_URLS: '', CANCEL_AFTER_HOURS: '0', CANCEL_AFTER_SNAPSHOTS: '1', MAX_MISSING_PERCENT: '100' });
  const signer = new SignerService(cfg);
  await signer.init();
  const start = (c) => {
    const log = new EventLogService(c);
    log.init();
    const trust = new SourceTrustService(c);
    trust.init();
    const sync = new SyncService(c, new HubClient(c), log, signer, trust);
    sync.init();
    const reg = new RegisterService(log, trust);
    return { log, sync, reg, analysis: new AnalysisService(c, log, reg, sync) };
  };
  let service = start(cfg);
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-01T12:00:00.000Z') });
  /** The hub publishes a snapshot at noon of the day, and the service reads it an hour later. */
  const day = async (date, ...wrps) => {
    Object.assign(hub, { wrps, syncedAt: `${date}T12:00:00.000Z` });
    mock.timers.setTime(Date.parse(`${date}T13:00:00.000Z`));
    await service.sync.syncNow();
    assert.equal(service.sync.status().lastError, undefined);
    return service.analysis.current();
  };
  const read = (date) => `${date}T13:00:00.000Z`;
  const snapshotEvents = (s, at) => s.events.filter((e) => e.source === 'snapshot' && (!at || e.at === read(at))).map((e) => [e.kind, e.rpId, e.detail]);
  const count = (s, kind, id) => s.events.filter((e) => e.kind === kind && e.rpId === id).length;

  const announced = { revokedAt: '2026-03-10T08:00:00.000Z', revocationReason: 'affiliationChanged' };
  const A = {
    intendedUses: [use('a1', { purpose: text('First purpose', 'Erster Zweck') }), use('a2', { createdAt: '2026-01-02T10:00:00.000Z' })],
    providedAttestations: [attestation('x'), attestation('y'), attestation('z', { meta: { vctValues: ['urn:example:y'] } })],
    certificates: [cert(1, 'c1', announced), cert(1, 'c2', { ...announced, revokedAt: '2026-04-01T08:00:00.000Z' }), cert(1, 'c3')],
  };
  const B = { intendedUses: [use('b1')] };

  let s = await day('2026-03-01', wrp(1, A), wrp(2, B), wrp(3));
  check('the first state of the log is no change', snapshotEvents(s).length === 0 && s.meta.recordedStates === 1 && s.meta.historySince === read('2026-03-01'));
  check('times count from the hub, not from the clock', s.meta.hubSyncedAt === '2026-03-01T12:00:00.000Z');
  same('announced revocations are scheduled', s.events.filter((e) => e.kind.startsWith('certificate-')).map((e) => [e.kind, e.at, e.detail]), [
    ['certificate-revocation-scheduled', '2026-04-01T08:00:00.000Z', 'registration_certificate (affiliationChanged)'],
    ['certificate-revocation-scheduled', '2026-03-10T08:00:00.000Z', 'registration_certificate (affiliationChanged)'],
  ]);
  const registered = s.events.find((e) => e.kind === 'use-registered' && e.detail === '"First purpose"');
  same('a registered use carries its purpose', [registered.at, registered.purpose], ['2026-02-01T10:00:00.000Z', { en: 'First purpose', de: 'Erster Zweck' }]);
  check('the first record of a party is its earliest date', s.events.find((e) => e.kind === 'rp-first-seen' && e.rpId === 'id-1').at === '2026-01-02T10:00:00.000Z');
  check('announced events are not among the latest', overview(s.a, s.events, s.syncedAt).latestEvents.every((e) => e.kind !== 'certificate-revocation-scheduled'));
  const before = s.meta.state;

  // A new party; one use and one of two attestations that look the same are gone; the purpose of a use is changed.
  const A2 = { ...A, intendedUses: [use('a1', { purpose: text('New purpose') })], providedAttestations: A.providedAttestations.slice(0, 2) };
  s = await day('2026-03-02', wrp(1, A2), wrp(2, B), wrp(3), wrp(4));
  same('new party, removed use, removed attestation', snapshotEvents(s, '2026-03-02'), [['use-removed', 'id-1', '"Purpose a2"'], ['attestation-removed', 'id-1', 'urn:example:y'], ['rp-added', 'id-4', '']]);
  check('what was removed keeps its history', count(s, 'use-registered', 'id-1') === 2 && count(s, 'attestation-registered', 'id-1') === 3);
  check('a use is told with its latest purpose, once', s.events.filter((e) => e.purpose?.en === 'New purpose').length === 1 && !s.events.some((e) => e.purpose?.en === 'First purpose'));
  check('a first record does not move when its use is removed', s.events.find((e) => e.kind === 'rp-first-seen' && e.rpId === 'id-1').at === '2026-01-02T10:00:00.000Z');
  check('a new state has another state id', s.meta.state !== before && s.meta.recordedStates === 2);
  check('what the log found counts as latest, although the hub is older', overview(s.a, s.events, s.syncedAt).latestEvents[0].at === read('2026-03-02'));

  s = await day('2026-03-03', wrp(1, A2), wrp(3), wrp(4));
  same('a cancelled party is removed', snapshotEvents(s, '2026-03-03'), [['rp-removed', 'id-2', '']]);
  check('... and no longer a party of the register', !s.a.rp('id-2') && s.a.rps.length === 3 && s.search.search({ q: 'party' }, { offset: 0, limit: 50 }).total === 3);
  check('... but keeps its history', count(s, 'use-registered', 'id-2') === 1 && count(s, 'rp-first-seen', 'id-2') === 1);

  s = await day('2026-03-04', wrp(1, A2), wrp(2, { displayName: 'Party 2 renamed' }), wrp(3), wrp(4));
  same('a party that returns is added again, and its uses are not compared', snapshotEvents(s, '2026-03-04'), [['rp-added', 'id-2', '']]);
  check('events name a party by its latest name', s.events.filter((e) => e.rpId === 'id-2').every((e) => e.rpName === 'Party 2 renamed') && count(s, 'use-registered', 'id-2') === 1);

  // Status changes of a party and of a use.
  const A3 = { ...A2, status: 'suspended', intendedUses: [use('a1', { purpose: text('New purpose'), status: 'suspended' })] };
  s = await day('2026-03-05', wrp(1, A3), wrp(2), wrp(3), wrp(4));
  same('status changes', snapshotEvents(s, '2026-03-05'), [['rp-status', 'id-1', 'active → suspended'], ['use-status', 'id-1', '"New purpose": valid → suspended'], ['rp-changed', 'id-2', 'name']]);
  same('... and what is different about a party', s.events.find((e) => e.kind === 'rp-changed').changes, [{ detail: 'name', removed: ['Party 2 renamed'], added: ['Party 2'] }]);
  check('a suspended party is still in the register', s.a.rp('id-1')?.status === 'suspended');

  // One announcement is withdrawn; the other takes effect.
  const certs = [cert(1, 'c1', announced), cert(1, 'c2'), cert(1, 'c3')];
  s = await day('2026-03-06', wrp(1, { ...A3, certificates: certs }), wrp(2), wrp(3), wrp(4));
  same('a withdrawn announcement leaves no event, and is no change of the party', [s.events.filter((e) => e.kind.startsWith('certificate-')).map((e) => [e.kind, e.at]), snapshotEvents(s, '2026-03-06')], [[['certificate-revocation-scheduled', announced.revokedAt]], []]);
  s = await day('2026-03-11', wrp(1, { ...A3, certificates: [cert(1, 'c1', { ...announced, status: 'revoked' }), certs[1], certs[2]] }), wrp(2), wrp(3), wrp(4));
  same('an announced revocation in effect is one event, with the reason of the hub', s.events.filter((e) => e.kind.startsWith('certificate-')).map((e) => [e.kind, e.at, e.detail]), [['certificate-revoked', announced.revokedAt, 'registration_certificate (affiliationChanged)']]);
  same('certificates in the statistics', (({ kinds, revoked, unspecified, reasons, firstExpiry, expiring }) => ({ kind: kinds[0], revoked, unspecified, reasons, firstExpiry, expiring: expiring.total }))(ecosystem(s.a, s.syncedAt).certificates), {
    kind: { kind: 'registration_certificate', total: 3, valid: 2, revoked: 1 },
    revoked: 1,
    unspecified: 0,
    reasons: [{ reason: 'affiliationChanged', certificates: 1 }],
    firstExpiry: '2027-01-15T00:00:00.000Z',
    expiring: 0,
  });

  // An entry of the hub that is corrected keeps its id: no removal, no second registration.
  const A4 = { ...A3, certificates: [cert(1, 'c1', { ...announced, status: 'revoked' }), certs[1], certs[2]], providedAttestations: [A.providedAttestations[0], attestation('y', { meta: { vctValues: ['urn:example:corrected'] } })] };
  s = await day('2026-03-12', wrp(1, A4), wrp(2), wrp(3), wrp(4));
  same('a corrected attestation is the same attestation', [snapshotEvents(s, '2026-03-12'), s.events.filter((e) => e.kind === 'attestation-registered').map((e) => e.detail).sort()], [[], ['urn:example:corrected', 'urn:example:x', 'urn:example:y']]);

  // A party that moves to another country has another wrpId and the same hub id.
  const moved = wrp(1, { ...A4, country: 'AT' });
  const told = () => [count(s, 'rp-first-seen', 'id-1'), count(s, 'use-registered', 'id-1'), count(s, 'attestation-registered', 'id-1'), s.a.rps.filter((r) => r.id === 'id-1').length, s.a.rp('id-1').certificates.length];
  const toldBefore = told();
  s = await day('2026-03-13', moved, wrp(2), wrp(3), wrp(4));
  check('the registration under the old wrpId is cancelled', service.log.upTo(service.log.head).filter((e) => e.published_at === read('2026-03-13')).map((e) => e.wrp_id).join() === 'DP:AT-du-1,DP:DE-du-1');
  same('a party that moves to another wrpId stays one party, with its certificates', [snapshotEvents(s, '2026-03-13'), told(), s.a.rp('id-1').country], [[['rp-changed', 'id-1', 'country']], toldBefore, 'AT']);
  s = await day('2026-03-14', { ...moved, status: 'active' }, wrp(2), wrp(3), wrp(4));
  same('... and its changes go on', snapshotEvents(s, '2026-03-14'), [['rp-status', 'id-1', 'suspended → active']]);
  s = await day('2026-03-15', wrp(2), wrp(3), wrp(4));
  same('... until it leaves', snapshotEvents(s, '2026-03-15'), [['rp-removed', 'id-1', '']]);
  s = await day('2026-03-16', wrp(1, A4), wrp(2), wrp(3), wrp(4));
  same('... or comes back under the first wrpId', [snapshotEvents(s, '2026-03-16'), told()], [[['rp-added', 'id-1', '']], toldBefore]);
  check('the analysis leaves no states in the cache of the register service', service.reg.cache.size === 0);

  // Events are the same when the whole log is read at once.
  const { events: eventsNow, meta: metaNow } = s;
  service = start(cfg);
  s = service.analysis.current();
  same('a restart gives the same events', s.events, eventsNow);
  same('... and the same state id', [s.meta, s.meta.recordedStates], [metaNow, 12]);
  mock.timers.setTime(Date.parse('2027-06-01T00:00:00.000Z'));
  service = start(cfg);
  same('validity counts from the hub, not from the clock', ecosystem(service.analysis.current().a, metaNow.hubSyncedAt).certificates.kinds.map((k) => [k.total, k.valid])[0], [3, 2]);
  same('... in every answer', service.analysis.current().meta, metaNow);

  // Readers of the first revision have no names for the new kinds.
  const all = { offset: 0, limit: 500 };
  const list = (filter) => changes(s.events, filter, all, (id) => !!s.a.rp(id));
  const basic = list({});
  check('the new kinds are only told on request', basic.events.items.length === s.events.filter((e) => !['rp-changed', 'credential-requested'].includes(e.kind)).length && !basic.options.topics.includes('request') && !basic.options.kinds.some((k) => k === 'rp-changed' || k === 'credential-requested') && basic.months.every((m) => m.topics.every((t) => t.topic !== 'request')));
  check('... and then all of them', list({ extended: true }).events.total === s.events.length && list({ extended: true }).options.topics[0] === 'request');
  check('the parties of a month are those the search finds for it', list({ extended: true }).months.every((m) => m.parties === partiesChangedIn(s.events, m.month, (id) => !!s.a.rp(id)).size) && basic.months.every((m) => m.parties === partiesChangedIn(s.events, m.month, (id) => !!s.a.rp(id)).size));
  const own = list({ extended: true, party: 'id-2' });
  check('the history of one party', own.events.total === s.events.filter((e) => e.rpId === 'id-2').length && own.events.items.every((e) => e.party.id === 'id-2') && own.events.total > 3);

  // Changes from before the log.
  const file = path.join(tmp(), 'earlier.json');
  const at = '2026-02-20T00:00:00.000Z';
  fs.writeFileSync(file, JSON.stringify({ source: 'test', since: '2026-02-19T00:00:00.000Z', states: 1, events: [{ at, kind: 'rp-added', party: { id: 'id-3', name: 'Old name' }, detail: '' }] }));
  service = start({ ...cfg, earlierChangesPath: file });
  s = service.analysis.current();
  same('earlier changes are merged under the latest name', s.events.filter((e) => e.at === at), [{ at, kind: 'rp-added', source: 'snapshot', rpId: 'id-3', rpName: 'Party 3', detail: '' }]);
  check('... and the history begins with them', s.meta.historySince === '2026-02-19T00:00:00.000Z' && s.meta.recordedStates === 13 && s.events.length === eventsNow.length + 1);
  mock.timers.reset();

  const earlierOf = (env) => loadConfig(env).earlierChangesPath;
  check('earlier changes only for the real hub', fs.existsSync(earlierOf({})) && earlierOf({ HUB_BASE_URL: HUB }) === undefined && earlierOf({ EARLIER_CHANGES_PATH: '' }) === undefined && earlierOf({ HUB_BASE_URL: HUB, EARLIER_CHANGES_PATH: file }) === file);
}
{
  // A log of an early version: records without x_source, then the same with it.
  const jws = (payload) => `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.e30`;
  const record = (extra) => ({ sub: 'DP:DE-1', registration_status: 'active', tradeName: 'Early', country: 'DE', isPSB: false, entitlements: [], ...extra });
  const source = (...ids) => ({ x_source: { id: 'hub-id', providedAttestations: [], intendedUses: ids.map((id) => ({ intendedUseId: id, status: 'valid', createdAt: '2026-02-01T10:00:00.000Z', purpose: [], requestedCredentials: [] })) } });
  const event = (n, payload) => ({ event_type: 'registration_recorded', published_at: `2026-03-0${n}T00:00:00.000Z`, wrp_id: 'DP:DE-1', registration_record: { encoded: jws(payload) } });
  const history = new RegisterHistory();
  history.read([event(1, record({})), event(2, record(source('u1'))), event(3, record({ ...source('u1'), policy: [] }))]);
  same('records that differ by the mapping only give no event', history.events(() => [], '2026-03-05T00:00:00.000Z').map((e) => [e.kind, e.rpId]), [['rp-first-seen', 'hub-id'], ['use-registered', 'hub-id']]);
  history.read([event(4, record({ ...source(), registration_status: 'suspended' }))]);
  check('... and is no further register state', history.recordedStates() === 3 && history.recordedStates(['2026-03-03T00:00:00.000Z', '2026-01-01T00:00:00.000Z']) === 2);
  same('reading on finds the next changes', history.events(() => [], '2026-03-05T00:00:00.000Z').slice(0, 2).map((e) => [e.kind, e.detail]), [['rp-status', 'active → suspended'], ['use-removed', 'u1']]);
}
{
  // What a party asks for, and what is different about it.
  const jws = (payload) => `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.e30`;
  const asks = (id, createdAt, ...creds) => ({ intendedUseId: id, status: 'valid', createdAt, purpose: [], requestedCredentials: creds });
  const event = (n, uses, extra = {}) => ({
    sequence_number: String(n),
    event_type: 'registration_recorded',
    published_at: `2026-03-0${n}T00:00:00.000Z`,
    wrp_id: 'DP:DE-1',
    registration_record: { encoded: jws({ sub: 'DP:DE-1', registration_status: 'active', tradeName: 'P', country: 'DE', isPSB: false, entitlements: [], x_source: { id: 'hub-id', providedAttestations: [], intendedUses: uses }, ...extra }) },
  });
  const syncedAt = '2026-03-09T00:00:00.000Z';
  const told = (h, kind) => h.events(() => [], syncedAt).filter((e) => e.kind === kind);
  const requested = (h) => told(h, 'credential-requested').map((e) => [e.family, e.detail, e.at.slice(0, 10), e.source]);
  const mdocPid = { format: 'mso_mdoc', meta: { doctypeValue: 'eu.europa.ec.eudi.pid.1' }, claims: [] };
  const u1 = asks('u1', '2026-02-01T10:00:00.000Z', pid('a'));
  const u2 = asks('u2', '2026-02-10T10:00:00.000Z', mdocPid);
  const h = new RegisterHistory();
  h.read([event(1, [u2, u1])]);
  same('the first use with a credential is the first request, in whatever format', requested(h), [['pid', PID, '2026-02-01', 'register']]);
  h.read([event(2, [u2, u1, asks('u3', '2026-03-01T12:00:00.000Z', mdl('x'), pid('b'))])]);
  same('a new use with a new credential is a request, one with a known credential is not', requested(h), [['mdl', 'org.iso.18013.5.1.mDL', '2026-03-01', 'register'], ['pid', PID, '2026-02-01', 'register']]);
  h.read([event(3, [asks('u1', '2026-02-01T10:00:00.000Z', pid('a'), { ...pid('a'), meta: { vctValues: ['urn:example:new'] } })])]);
  same('a credential that is added to a known use has the time it was seen', requested(h)[0], ['type:urn:example:new', 'urn:example:new', '2026-03-03', 'snapshot']);
  check('... and a removed use keeps its request', requested(h).length === 3);
  h.read([event(4, [{ ...u2, createdAt: '2026-01-20T10:00:00.000Z' }, u1])]);
  same('... and a date that the register corrects is corrected here', requested(h).at(-1), ['pid', 'eu.europa.ec.eudi.pid.1', '2026-01-20', 'register']);
  h.read([event(4, [u2, u1])]);
  check('a credential that is asked for again is not new', requested(h).length === 3);

  const at = (n, extra, remapped = false) => h.read([event(n, [u1], extra)], (sequence) => remapped && sequence === n);
  const latest = () => told(h, 'rp-changed').filter((e) => e.at === h.events(() => [], syncedAt).find((x) => x.kind === 'rp-changed').at).flatMap((e) => e.changes);
  at(5, { tradeName: 'Q', country: 'AT', isPSB: true });
  same('changed details have the values that went and came', latest(), [{ detail: 'name', removed: ['P'], added: ['Q'] }, { detail: 'country', removed: ['DE'], added: ['AT'] }, { detail: 'sector', removed: ['private'], added: ['public'] }]);
  at(6, { tradeName: 'R', country: 'AT', isPSB: true }, true);
  check('a new mapping of the same hub data is no change of the party', told(h, 'rp-changed').length === 1);
  at(7, { tradeName: 'R', country: 'AT', isPSB: true });
  check('... nor is a record without a difference', told(h, 'rp-changed').length === 1);

  const rp = { name: 'N', legalNames: ['A', 'B'], country: 'DE', isPublic: false, entitlements: [], description: { en: 'x' }, infoUris: [], supportUris: [], emails: ['a@example.org'], phones: ['1'], authority: null };
  same('the order of a list is no change', detailChanges(rp, { ...rp, legalNames: ['B', 'A'] }), []);
  same('contact data and descriptions are named, not repeated', detailChanges(rp, { ...rp, description: { en: 'y' }, emails: ['b@example.org'], phones: [] }), [{ detail: 'description' }, { detail: 'emails' }, { detail: 'phones' }]);
}
{
  // The table for spreadsheets.
  const party = (id, extra) => ({ id, wrpId: `DP:DE-${id}`, name: id, legalNames: [], country: 'DE', isPublic: false, status: 'active', authority: null, entitlements: [], certificates: [], provides: [], uses: [], roles: { issuer: false, verifier: false }, ...extra });
  const evil = party('=HYPERLINK("http://x")', { legalNames: ['  +1', '@x'], authority: { name: 'fine;=40+2;\u200B@y' }, uses: [{ id: 'u', status: 'valid', createdAt: '2026-02-01T10:00:00.000Z', purpose: { en: 'a, "b"; c\nd', de: '\u200B=1+1' }, categories: ['age'], privacyPolicy: null, credentials: [{ family: 'pid', type: PID, claims: [{ key: 'pid|birthdate', path: 'birthdate' }, { key: 'pid|address/postal_code', path: 'address/postal_code' }] }] }] });
  const rps = [evil, party('Idle')];
  const a = new Analytics({ rps, families: [{ id: 'pid', label: 'PID', labelDe: 'PID', types: [PID] }] });
  const matches = rps.map((rp) => ({ rp, uses: rp.uses }));
  const [en, de] = ['en', 'de'].map((lang) => csv(a, matches, lang));
  check('the table begins with a byte order mark and has one line per use, or one per party without any', en.startsWith('\uFEFFOrganisation,Legal names,') && en.endsWith('\r\n') && en.split('\r\n').length === 4 && en.split('\r\n')[2].startsWith('Idle,'));
  check('a text cannot run as a formula, also where a program splits it at another separator', en.includes('"\'=HYPERLINK(""http://x"")"') && en.includes('"\'  +1,\' @x"') && en.includes('"fine;\'=40+2;\'\u200B@y"') && en.includes("'\u200B=1+1"));
  check('separators, quotes and line breaks are quoted', en.includes('"a, ""b""; c\nd"'));
  check('German has semicolons and German names', de.startsWith('\uFEFFOrganisation;Rechtliche Namen;') && de.includes(';"Geburtsdatum, Postleitzahl";"birthdate, address/postal_code";') && de.includes(';2026-02-01;'));
  const columns = (line) => line.replace(/"(?:[^"]|"")*"/g, '').split(';').length;
  check('no separator of a spreadsheet is outside quotes, but the one of the file', !/[;\t]/.test(en.replace(/"(?:[^"]|"")*"/g, '')) && !/[,\t]/.test(de.replace(/"(?:[^"]|"")*"/g, '')));
  same('every line has all columns', de.split('\r\n').slice(0, 3).map(columns), [21, 21, 21]);
}
{
  // Records without ids of the attestations, then the same with them.
  const jws = (payload) => `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.e30`;
  const event = (n, ...ids) => ({
    event_type: 'registration_recorded',
    published_at: `2026-03-0${n}T00:00:00.000Z`,
    wrp_id: 'DP:DE-1',
    registration_record: { encoded: jws({ sub: 'DP:DE-1', registration_status: 'active', tradeName: 'Early', country: 'DE', isPSB: false, entitlements: [], x_source: { id: 'hub-id', intendedUses: [], providedAttestations: ids.map((id) => ({ id, format: 'dc+sd-jwt', meta: { vctValues: ['same'] }, createdAt: '2026-02-01T10:00:00.000Z' })) } }) },
  });
  const history = new RegisterHistory();
  history.read([event(1, undefined, undefined, undefined), event(2, undefined, undefined), event(3, 'a', 'b')]);
  const kinds = () => history.events(() => [], '2026-03-05T00:00:00.000Z').map((e) => [e.kind, e.at.slice(0, 10)]);
  const registered = [...Array(3).fill(['attestation-registered', '2026-02-01']), ['rp-first-seen', '2026-02-01']].sort();
  same('attestations that get their id are not new ones', kinds().sort(), [...registered, ['attestation-removed', '2026-03-02']].sort());
  history.read([event(4, 'b')]);
  same('... and are known by it from then on', kinds().sort(), [...registered, ['attestation-removed', '2026-03-02'], ['attestation-removed', '2026-03-04']].sort());
}
{
  const w = (wrpId, seq, status = 'active') => ({ wrpId, tradeName: `T${seq}`, status, lastSequenceNumber: String(seq), firstRegisteredAt: '2026-03-01T00:00:00.000Z', certificates: [], services: [], entitlements: [], x_source: { id: 'same', intendedUses: [], providedAttestations: [] } });
  same('two registrations with one hub id are one party, the later one', registeredParties([w('b', 9), w('a', 5), w('c', 12, 'cancelled')]).rps.map((r) => r.name), ['T9']);
}

{
  // One word many times: looked up once, with the result of all of them.
  const rps = ['Alpha Bank', 'Alpha Alpha Shop', 'Beta Bank'].map((name, i) => ({ id: `s${i}`, name, legalNames: [], description: { en: name }, uses: [], provides: [], certificates: [], roles: {} }));
  const search = new SearchIndex(new Analytics({ rps, families: [] }));
  const index = search.warm();
  const queries = ['alpha', 'Alpha bank ALPHA', 'bank:bank bank', 'alpa beta', '- -', 'shop alpha alpha alpha'];
  same('a search text finds what it did, in the same order', queries.map((q) => search.find(q)), queries.map((q) => index.search(q).map((r) => r.id)));
  const lookedUp = [];
  const { search: original } = index;
  index.search = (q, options) => (lookedUp.push(q), original.call(index, q, options));
  search.find('e '.repeat(100));
  search.find('e:E:'.repeat(50));
  same('a repeated word is looked up once', lookedUp, ['e', 'e']);
}

// ---- a running service
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
async function serve(env) {
  const port = await new Promise((resolve) => {
    const s = http.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['dist/main.js'], { cwd: root, env: { ...process.env, PORT: String(port), PUBLIC_BASE_URL: base, HUB_BASE_URL: HUB, SOURCE_CA_URLS: '', DATA_DIR: tmp(), ...env }, stdio: 'ignore' });
  const until = Date.now() + 30_000;
  for (;;) {
    const status = await fetch(`${base}/status`).then((r) => r.json(), () => undefined);
    if (status && (env.SYNC_DISABLED || status.sync.lastSuccessAt)) break;
    if (Date.now() > until) throw new Error('the service did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
  const data = async (p) => {
    const r = await fetch(base + p);
    if (r.status !== 200) throw new Error(`${p} answered ${r.status}: ${await r.text()}`);
    return (await r.json()).data;
  };
  return { base, data, stop: () => child.kill() };
}
/** Checks an answer against the instance OpenAPI document, which must also name every member. */
async function validator(base) {
  const doc = await (await fetch(`${base}/openapi.json`)).json();
  const closed = (x) => {
    if (Array.isArray(x)) return x.map(closed);
    if (!x || typeof x !== 'object') return x;
    const out = Object.fromEntries(Object.entries(x).map(([k, v]) => [k, closed(v)]));
    return x.type === 'object' && x.properties && !('additionalProperties' in x) ? { ...out, additionalProperties: false } : out;
  };
  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
  const names = Object.keys(doc.components.schemas).filter((n) => n.startsWith('XAnalysis'));
  ajv.addSchema({ $id: 'doc', components: { schemas: Object.fromEntries(names.map((n) => [n, closed(doc.components.schemas[n])])) } });
  const local = (x) => JSON.parse(JSON.stringify(closed(x)).replaceAll('"#/components', '"doc#/components'));
  return {
    doc,
    async check(p) {
      const url = new URL(p, base);
      const template = doc.paths[url.pathname] ? url.pathname : '/x/parties/{id}';
      const operation = doc.paths[template].get;
      const undocumented = [...url.searchParams.keys()].filter((k) => !operation.parameters.some((q) => q.name === k));
      const validate = ajv.compile(local(operation.responses['200'].content['application/json'].schema));
      const ok = validate(await (await fetch(url)).json());
      return ok && !undocumented.length ? '' : `${p}: ${undocumented} ${JSON.stringify(validate.errors?.slice(0, 3))}`;
    },
  };
}

// 240 parties. All ask for the PID, every third also for the mDL in the same use.
const N = 240;
hub.syncedAt = '2026-06-10T12:00:00.000Z';
hub.wrps = Array.from({ length: N }, (_, i) =>
  wrp(i, {
    isPublicSectorBody: i % 4 === 0,
    supervisoryAuthority: i % 5 ? { legalNames: [`Authority ${i % 3}`], country: 'DE', email: 'a@example.org', phone: null, uri: 'https://authority.example' } : null,
    serviceDescriptions: text(`Service ${i}`, `Dienst ${i}`),
    providedAttestations: i % 2 ? [attestation(`p${i}`, { meta: { vctValues: ['urn:example:pass'] } })] : [],
    certificates: [cert(i, `c${i}`)],
    intendedUses: [
      use(`${i}-1`, {
        createdAt: `2026-0${1 + (i % 6)}-01T10:00:00.000Z`,
        purpose: text('Check your identity', 'Identitätsprüfung'),
        privacyPolicy: i % 2 ? null : 'https://example.org/privacy',
        requestedCredentials: [pid('family_name', 'address', ...(i % 7 ? ['birthdate'] : [])), ...(i % 3 ? [] : [mdl('driving_privileges')])],
      }),
      use(`${i}-2`, { purpose: text(`Age check ${i}`), requestedCredentials: [pid('age_equal_or_over/18')] }),
    ],
  }),
);
// Names a register entry can contain, whatever they mean to JavaScript.
hub.wrps[0].intendedUses.push(use('0-3', { requestedCredentials: [pid('constructor', 'toString', ...Array.from({ length: 12 }, (_, k) => `rare_${k}`)), { format: 'dc+sd-jwt', meta: { vctValues: ['__proto__'] }, claims: [{ path: ['valueOf'] }] }] }));
hub.wrps[1].intendedUses.push(...Array.from({ length: 25 }, (_, k) => use(`1-many-${String(k).padStart(2, '0')}`, { purpose: text(`Other purpose ${k}`), requestedCredentials: [pid('given_name')] })));

const live = await serve({});
const E = encodeURIComponent;
try {
  // ---- 6. Limits
  const uses = N * 2 + 26;
  const o = await live.data('/x/stats/overview');
  same('overview counts everything', [o.parties, o.uses, o.publicParties, o.roles, o.latestEvents.length], [N, uses, N / 4, { verifier: N / 2, issuer: 0, both: N / 2, none: 0 }, 12]);
  check('weeks have no gaps, and the last one is still running', o.weeks.every((w, i) => !i || Date.parse(w.week) - Date.parse(o.weeks[i - 1].week) === 7 * 864e5) && o.weeks.filter((w) => w.partial).length === 1 && o.weeks.at(-1).partial && o.weeks.reduce((n, w) => n + w.uses, 0) === uses);
  const list = (await live.data('/x/stats/credentials')).families.find((f) => f.id === 'type:urn:example:pass').issuers;
  check('lists of parties are cut at 50', list.total === N / 2 && list.items.length === 50);
  const f = await live.data('/x/stats/fields');
  check('who asks for what is cut at 100 parties', f.parties.total === N && f.parties.items.length === 100 && f.askers === N && f.parties.items.every((p) => p.asks.every((c) => c < f.columns.length)));
  check('a whole address counts for its parts', f.fields.find((x) => x.key === 'pid|address/locality').viaWhole === N);
  const pidStats = await live.data('/x/stats/credential?id=pid');
  check('uses per purpose are cut at 50', pidStats.purposes.every((p) => p.uses.items.length === Math.min(50, p.uses.total)) && pidStats.purposes[0].uses.total === N);
  const field = await live.data(`/x/stats/field?key=${E('pid|family_name')}`);
  check('uses of a field are cut at 50', field.uses.total === N && field.uses.items.length === 50 && field.parties === N);
  const c = await live.data('/x/stats/combinations');
  const at = (key) => c.fields.findIndex((x) => x.key === key);
  check('pairs are counted in one intended use', c.matrix[at('pid|family_name')][at('pid|birthdate')] === N - Math.ceil(N / 7) && c.matrix[at('pid|family_name')][at('pid|age_equal_or_over/18')] === 0 && c.matrix[0][0] === c.fields[0].parties);
  check('combinations are cut at 16 fields and 20 pairs, the columns of the table at 18', c.fields.length === 16 && c.matrix.length === 16 && c.pairs.length === 20 && f.columns.length === 18 && f.fields.length > 18);
  same('combinations of credentials', c.combos[0], { id: 'mdl pid', families: ['mdl', 'pid'], uses: N / 3, parties: N / 3 });
  const eco = await live.data('/x/stats/ecosystem');
  check('the graph is cut at 200 parties', eco.graph.parties.length === 200 && eco.graph.hidden === N - 200);
  check('expiry only of valid certificates', eco.certificates.expiry.every((m) => /^\d{4}-\d{2}$/.test(m.month)));
  const q = await live.data('/x/quality');
  check('findings are cut at 100 per rule', q.rules.find((r) => r.rule === 'no-privacy-policy').findings.items.length === 100 && q.rules.find((r) => r.rule === 'no-privacy-policy').findings.total === N / 2);

  // ---- 7. Paging
  const pages = async (p, limit, pick = (d) => d) => {
    const items = [];
    for (;;) {
      const page = pick(await live.data(`${p}${p.includes('?') ? '&' : '?'}offset=${items.length}&limit=${limit}`));
      if (page.offset !== items.length || page.limit !== limit) throw new Error(`${p}: wrong page`);
      items.push(...page.items);
      if (!page.items.length || items.length >= page.total) return { total: page.total, items };
    }
  };
  const distinct = (r, id) => new Set(r.items.map(id)).size === r.total && r.items.length === r.total;
  const all = await pages('/x/search', 37);
  check('search: pages without gaps or duplicates, by name', all.total === N && distinct(all, (h) => h.id) && all.items.every((h, i) => !i || all.items[i - 1].name.localeCompare(h.name, 'de') <= 0));
  check('search with a text', distinct(await pages('/x/search?q=party', 41), (h) => h.id));
  check('uses', distinct(await pages('/x/uses', 100), (u) => u.id) && (await pages('/x/uses?category=age&family=pid', 100)).total === N);
  const changes = await pages('/x/changes', 170, (d) => d.events);
  check('changes, newest first', changes.total === o.totalEvents && changes.items.length === changes.total && changes.items.every((e, i) => !i || changes.items[i - 1].at >= e.at) && distinct(changes, (e) => JSON.stringify(e)));
  check('findings', distinct(await pages('/x/quality/findings?rule=no-privacy-policy', 33), (x) => x.party.id));
  const defaults = await Promise.all(['/x/search', '/x/uses', '/x/quality/findings', '/x/search?limit=5000', '/x/uses?limit=5000', '/x/quality/findings?limit=5000', '/x/search?offset=100000'].map(live.data));
  same('default and largest page', defaults.map((d) => [d.limit, d.items.length > 0]), [[50, true], [50, true], [100, true], [100, true], [100, true], [500, true], [50, false]]);
  const cd = await live.data('/x/changes');
  check('changes: 300 by default, 500 at most', cd.events.limit === 300 && cd.events.items.length === 300 && (await live.data('/x/changes?limit=9999')).events.limit === 500);

  // ---- 8. Search and filters
  const total = async (query) => (await live.data(`/x/search?${new URLSearchParams(query)}`)).total;
  same('filters', [
    await total({ sector: 'public' }),
    await total({ role: 'both' }),
    await total({ role: 'verifier' }),
    await total({ asks: 'mdl' }),
    await total({ issues: 'type:urn:example:pass' }),
    await total({ field: 'pid|address/locality', with: 'pid|birthdate' }),
    await total({ field: 'pid|family_name', with: 'pid|age_equal_or_over/18' }), // both, but not in one use
    await total({ combo: 'mdl pid' }),
    await total({ finding: 'no-privacy-policy' }),
    await total({ changed: '2026-02' }),
    await total({ category: 'age', asks: 'mdl' }),
  ], [N / 4, N / 2, N, N / 3, N / 2, N - Math.ceil(N / 7), 0, N / 3, N / 2, N, 0]);
  same('a value nothing matches gives no results', await Promise.all(['role', 'sector', 'authority', 'family', 'asks', 'issues', 'category', 'changed', 'finding', 'field', 'with', 'combo'].map((k) => total({ [k]: 'nothing' }))), Array(12).fill(0));
  check('an empty value is no filter', (await total({ role: '', q: '  ' })) === N);
  check('both languages, prefixes and slips find a party', (await total({ q: 'Führerschein' })) === N / 3 && (await total({ q: 'driv licence' })) === N / 3 && (await total({ q: 'identitätsprüfng' })) === N);
  const best = (await live.data('/x/search?q=party%2017')).items[0];
  check('a name counts most', best.name === 'Party 17', best.name);
  const many = (await live.data('/x/search?asks=pid&limit=100')).items.find((h) => h.id === 'id-1');
  same('uses with the same credentials and fields are one group', [many.totalUses, many.groups.map((g) => [g.size, g.otherPurposes.length]), many.more], [27, [[1, 0], [1, 0], [25, 20]], false]);
  check('a very long text is cut, not refused', (await fetch(`${live.base}/x/search?q=${'a'.repeat(3000)}`)).status === 200);
  const p1 = await live.data('/x/parties/id-1');
  same('a party', [p1.name, p1.role, p1.uses.length, p1.sameRole, p1.sameSector, p1.certificates[0].validUntil, p1.authority.name], ['Party 1', 'both', 27, N / 2, (N * 3) / 4, '2027-01-15T00:00:00.000Z', 'Authority 1']);

  const table = async (p) => {
    const r = await fetch(live.base + p);
    return { r, lines: Buffer.from(await r.arrayBuffer()).toString('utf8').split('\r\n').slice(0, -1) };
  };
  check('a blank filter finds nothing, and is not taken for the whole table', (await table('/x/search.csv?family=%20')).lines.length === 1);
  const whole = await table('/x/search.csv');
  check('the table has every match, not one page', whole.r.status === 200 && whole.r.headers.get('content-type') === 'text/csv; charset=utf-8' && whole.r.headers.get('content-disposition') === 'attachment; filename="eudi-register-2026-06-10.csv"' && whole.lines.length === 1 + uses, String(whole.lines.length));
  check('... of the search, with the uses that meet the filters', (await table('/x/search.csv?asks=mdl')).lines.length === 1 + N / 3 && (await table('/x/search.csv?q=xyzzyqq&lang=de')).lines.length === 1 && (await table('/x/search.csv?category=age')).lines.length === 1 + N);
  same('languages of the table', await Promise.all(['de', 'en', '', 'fr'].map(async (l) => (await table(`/x/search.csv?lang=${l}`)).r.status)), [200, 200, 200, 400]);
  check('new kinds of events on request', (await live.data('/x/stats/overview?extended=true')).totalEvents === o.totalEvents + N + N / 3 + 1 && (await live.data('/x/changes?extended=true')).options.topics.includes('request') && !(await live.data('/x/changes?extended=1')).options.topics.includes('request'));
  same('the changes of one party', (await live.data('/x/changes?party=id-1&extended=true')).events.items.filter((e) => e.kind === 'credential-requested').map((e) => [e.family, e.party.id]), [['pid', 'id-1']]);
  const links = (await live.data('/x/vocabulary')).links;
  same('links for people', links, { requestsFeed: `${live.base}/x/attestation-requests.atom`, subscribe: null, searchCsv: `${live.base}/x/search.csv`, privacy: null });
  check('... that work with the identifier of a party', p1.wrpId === 'DP:DE-du-1' && (await fetch(`${links.requestsFeed}?identifier=${E(p1.wrpId)}`)).status === 200);
  const health = await fetch(`${live.base}/health`);
  check('healthy after a sync', health.status === 200 && (await health.json()).status === 'ok');

  // ---- 9. HTTP
  const get = (p, headers = {}) =>
    new Promise((resolve, reject) => {
      // Plain http: fetch would decompress and add headers of its own.
      http.get(live.base + p, { headers }, (r) => {
        const chunks = [];
        r.on('data', (d) => chunks.push(d)).on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
  for (const p of ['/x/stats/overview', '/x/search?q=party', `/x/stats/field?key=${E('pid|family_name')}`]) {
    const plain = await get(p, { accept: 'application/jwt' });
    check(`${p}: JSON whatever the Accept header says`, plain.status === 200 && plain.headers['content-type'].startsWith('application/json') && !plain.headers['content-encoding'] && JSON.parse(plain.body).meta.apiVersion === 1);
    check('... with caching headers and CORS', plain.headers['cache-control'] === 'public, max-age=60' && plain.headers.vary === 'Accept-Encoding' && /^"[^"]+"$/.test(plain.headers.etag) && plain.headers['access-control-allow-origin'] === '*');
    const gz = await get(p, { 'accept-encoding': 'gzip, br' });
    check('... compressed on request', gz.headers['content-encoding'] === 'gzip' && gz.body.length < plain.body.length && require('node:zlib').gunzipSync(gz.body).equals(plain.body) && Number(gz.headers['content-length']) === gz.body.length && gz.headers.etag !== plain.headers.etag);
    const etags = [`"other", ${plain.headers.etag}`, `W/${plain.headers.etag}`, '"other"', gz.headers.etag];
    const known = await Promise.all(etags.map((t) => get(p, { 'if-none-match': t })));
    same('... 304 for a known ETag', known.map((r) => [r.status, r.body.length > 0]), [[304, false], [304, false], [200, true], [200, true]]);
    check('... 304 for the compressed one', (await get(p, { 'if-none-match': gz.headers.etag, 'accept-encoding': 'gzip' })).status === 304);
  }
  check('a small answer is not compressed', !(await get('/x/search?q=xyzzyqq', { 'accept-encoding': 'gzip' })).headers['content-encoding']);
  const head = await fetch(`${live.base}/x/stats/overview`, { method: 'HEAD' });
  check('HEAD', head.status === 200 && (await head.text()) === '');

  const status = async (p) => (await fetch(live.base + p)).status;
  const bad = ['/x/search?offset=-1', '/x/search?offset=x', '/x/uses?limit=0', '/x/uses?limit=1.5', '/x/changes?limit=', '/x/quality/findings?offset=1e3', '/x/search?q=a&q=b', '/x/stats/credential', '/x/stats/field', '/x/vocabulary?as_of_sequence=1', '/x/search?evaluated_at=2026-01-01T00:00:00Z', '/x/parties/id-1?as_of_sequence=1'];
  same('malformed parameters and register states are refused', await Promise.all(bad.map(status)), bad.map(() => 400));
  const missing = ['/x/stats/credential?id=nope', '/x/stats/credential?id=constructor', '/x/stats/field?key=nope', `/x/stats/field?key=${E('pid|nope')}`, `/x/stats/field?key=${E('__proto__|toString')}`, '/x/parties/nope'];
  same('unknown credential, field or party', await Promise.all(missing.map(status)), missing.map(() => 404));
  same('odd names in the register are only names', await Promise.all([`/x/stats/field?key=${E('pid|constructor')}`, `/x/stats/credential?id=${E('type:__proto__')}`, `/x/stats/fields?family=${E('type:__proto__')}`].map(status)), [200, 200, 200]);
  check('unknown parameters are ignored', (await status('/x/stats/overview?foo=1')) === 200);
  same('an unknown family falls back to the PID', [(await live.data('/x/stats/fields?family=nope')).family, (await live.data('/x/stats/combinations?family=constructor')).family], ['pid', 'pid']);
  check('an unknown month or topic gives an empty list', (await live.data('/x/changes?month=1999-01')).events.total === 0 && (await live.data('/x/changes?topic=nope')).months.length === 0);
  check('other resources under /x still answer', (await status('/x/export')) === 200 && (await status('/x/feed.atom')) === 200);

  // ---- 10. OpenAPI and discovery
  const v = await validator(live.base);
  const urls = ['/x/vocabulary', '/x/stats/overview', '/x/stats/credentials', '/x/stats/credential?id=pid', '/x/stats/fields', '/x/stats/fields?family=mdl', `/x/stats/field?key=${E('pid|address/locality')}`, '/x/stats/combinations', '/x/stats/ecosystem', '/x/uses?family=pid&category=age&field=x&limit=5', '/x/uses', '/x/search', '/x/search?q=party&role=both&sector=private&authority=x&family=pid&asks=pid&issues=x&category=age&changed=2026-01&finding=x&field=x&with=x&combo=x&offset=0&limit=1', '/x/search/options', '/x/parties/id-0', '/x/parties/id-1', '/x/changes', '/x/changes?topic=use&kind=use-registered&month=2026-01&offset=2&limit=3', '/x/changes?extended=true&party=id-1', '/x/stats/overview?extended=true', '/x/quality', '/x/quality/findings?rule=no-privacy-policy&offset=1&limit=2'];
  same('answers are as the OpenAPI document says', (await Promise.all(urls.map(v.check))).filter(Boolean), []);
  const extensions = (await (await fetch(`${live.base}/.well-known/registrar-api`)).json()).x_extensions;
  const linked = Object.values(extensions).map((u) => u.replace(live.base, '').split('?')[0]);
  same('the discovery document names every analysis resource', Object.keys(v.doc.paths).filter((p) => v.doc.paths[p].get?.tags?.[0].startsWith('Analysis') && !linked.includes(p)), []);
} finally {
  live.stop();
}

// ---- 11. An empty log
const empty = await serve({ SYNC_DISABLED: 'true' });
try {
  const urls = ['/x/vocabulary', '/x/stats/overview', '/x/stats/credentials', '/x/stats/credential?id=pid', '/x/stats/fields', `/x/stats/field?key=${E('pid|family_name')}`, '/x/stats/combinations', '/x/stats/ecosystem', '/x/uses', '/x/search', '/x/search?q=party', '/x/search/options', '/x/parties/id-1', '/x/changes', '/x/quality', '/x/quality/findings'];
  const answers = await Promise.all(urls.map((u) => fetch(empty.base + u)));
  // Not an empty register, and no 404 for a party: a reader would keep that in place of its last good answer.
  same('before the first sync there is no answer to keep', await Promise.all(answers.map(async (r) => [r.status, r.headers.get('cache-control'), (await r.json()).error])), urls.map(() => [503, 'no-store', 'not_ready']));
  const health = await fetch(`${empty.base}/health`);
  same('no sync, no health', [health.status, (await health.json()).status], [503, 'stale']);
  const { paths } = await (await fetch(`${empty.base}/openapi.json`)).json();
  check('... as the OpenAPI document says', urls.every((u) => (paths[u.split('?')[0]] ?? paths['/x/parties/{id}']).get.responses['503']));
} finally {
  empty.stop();
}

server.close();
console.log(`${passed}/${passed + failed} analysis checks passed`);
process.exit(failed ? 1 : 0);

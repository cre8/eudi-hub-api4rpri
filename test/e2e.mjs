// End-to-end check of a running instance against the instance OpenAPI document
// and the requirements of EN 319 486 draft V0.0.3.
// Usage: BASE=http://localhost:3486 node test/e2e.mjs
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { X509Certificate, createHash, verify as cverify } from 'node:crypto';

const BASE = process.env.BASE ?? 'http://localhost:3486';
let failures = 0;
let checks = 0;
const ok = (cond, msg) => {
  checks++;
  if (!cond) {
    failures++;
    console.log('FAIL', msg);
  }
};

const get = (path, accept = 'application/json') => fetch(BASE + path, { headers: accept ? { Accept: accept } : {}, redirect: 'manual' });
const json = async (path) => {
  const r = await get(path);
  ok(r.status === 200, `${path} -> ${r.status}`);
  return r.json();
};

// ---- schemas from the instance document
const doc = await (await fetch(BASE + '/openapi.json')).json();
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({ $id: 'doc', components: doc.components });
const validate = (schemaName, value, where) => {
  const v = ajv.getSchema(`doc#/components/schemas/${schemaName}`);
  const valid = v(value);
  ok(valid, `${where} does not match ${schemaName}: ${JSON.stringify(v.errors?.slice(0, 3))}`);
};

// ---- discovery
const disc = await json('/.well-known/registrar-api');
validate('DiscoveryDocument', disc, 'discovery');
ok(disc.registry_uri === disc.api_base_url, 'API-5.1.3-03');
// An unofficial mirror says so, and does not use the registrar's identifier.
if (disc.x_mirror) {
  ok(disc.x_mirror.unofficial === true && !!disc.x_mirror.notice && !!disc.x_mirror.source_api, 'x_mirror names the mirror and its source');
  ok(disc.registrar_id !== 'DE-EUDI-HUB', 'a mirror does not use the registrar identifier of the hub');
}

// ---- complete list via cursors, with JSON
let all = [];
let path = '/wrp?limit=7';
let firstSnap;
for (let i = 0; i < 100 && path; i++) {
  const r = await get(path);
  ok(r.headers.get('vary')?.includes('Accept'), 'Vary: Accept');
  const page = await r.json();
  validate('WalletRelyingPartyPage', page, `GET ${path}`);
  firstSnap ??= page.snapshot;
  ok(JSON.stringify(page.snapshot) === JSON.stringify(firstSnap), 'every page reports the same snapshot');
  all.push(...page.data);
  if (page.pagination.has_next_page) {
    ok(r.headers.get('link')?.includes('rel="next"'), 'Link next header');
    path = `/wrp?limit=7&cursor=${page.pagination.next_cursor}`;
  } else {
    ok(page.pagination.next_cursor === undefined, 'API-5.4.4-04');
    path = undefined;
  }
}
const ids = all.map((w) => w.wrpId);
ok(new Set(ids).size === ids.length, 'every WRP exactly once');
ok(ids.join('\n') === [...ids].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))).join('\n'), 'ordered by wrpId (UTF-8)');
console.log(`WRPs: ${all.length}, intended uses: ${all.reduce((n, w) => n + w.intendedUses.length, 0)}, certificates: ${all.reduce((n, w) => n + w.certificates.length, 0)}`);

// ---- signed statement (default representation)
const ta = new X509Certificate(await (await fetch(disc.certificate_authority_uri.replace(disc.api_base_url, BASE))).text());
const verifyJws = (jws, typ) => {
  const [h, p, s] = jws.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url'));
  ok(header.alg === 'ES256' && header.typ === typ && Number.isInteger(header.iat) && Array.isArray(header.x5c), `JWS header ${typ}`);
  const leaf = new X509Certificate(Buffer.from(header.x5c[0], 'base64'));
  ok(leaf.verify(ta.publicKey), 'x5c[0] issued by the trust anchor');
  ok(cverify('sha256', Buffer.from(`${h}.${p}`), { key: leaf.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), `signature ${typ}`);
  return { header, payload: JSON.parse(Buffer.from(p, 'base64url')) };
};
{
  const r = await get('/wrp?status=active&limit=2', null);
  ok(r.headers.get('content-type')?.startsWith('application/jwt'), 'API-5.1.4-02 default application/jwt');
  const { header, payload } = verifyJws(await r.text(), 'register-statement+jwt');
  ok(payload.iss === disc.registry_uri && payload.iat === header.iat && payload.statement_type === 'wrp_page', 'statement claims');
  ok(!disc.x_mirror || payload.x_mirror?.unofficial === true, 'statements of a mirror carry x_mirror');
  ok(payload.request.path === '/wrp' && payload.request.query === 'limit=2&status=active', `request claim sorted: ${payload.request.query}`);
}
ok((await get('/wrp', 'text/html')).status === 406, '406');

// ---- one WRP, its service, registration records
const w = all.find((x) => x.intendedUses.length && x.certificates.some((c) => c.status === 'revoked')) ?? all[0];
const one = await json(`/wrp/${encodeURIComponent(w.wrpId)}`);
validate('WalletRelyingPartyResponse', one, 'GET /wrp/{id}');
const byIdent = await get(`/wrp/${encodeURIComponent(w.identifier.find((i) => i.identifier !== w.wrpId).identifier)}`);
ok(byIdent.status === 200 && (await byIdent.json()).data.wrpId === w.wrpId, 'lookup by identifier value');
ok((await get('/wrp/does-not-exist')).status === 404, '404 WRP');
const svc = await json(`/wrp/${encodeURIComponent(w.wrpId)}/services/default`);
ok(svc.data.services.length === 1, 'service view');
ok((await get(`/wrp/${encodeURIComponent(w.wrpId)}/services/nope`)).status === 404, 'API-5.4.1-10');
for (const rr of one.data.registrationRecords) {
  const { payload } = verifyJws(rr.record.encoded, 'wrp-registration+jwt');
  validate('RegistrationRecord', payload, 'registration record payload');
  ok(payload.sub === w.wrpId, 'API-5.6.2-05');
}
for (const c of w.certificates) {
  const bytes = c.certificate.mediaType === 'application/pkix-cert' ? Buffer.from(c.certificate.encoded, 'base64') : Buffer.from(c.certificate.encoded);
  ok(c.certificateFingerprint === 'sha-256:' + createHash('sha256').update(bytes).digest('hex'), 'API-5.6.1-03 fingerprint');
}

// ---- filters
const iu = w.intendedUses[0];
const cred = iu?.credentials[0];
if (cred) {
  const meta = cred.meta.vct_values?.[0] ?? cred.meta.doctype_value;
  const p = await json(`/wrp?credentialMeta=${encodeURIComponent(meta)}&credentialFormat=${encodeURIComponent(cred.format)}`);
  ok(p.data.some((x) => x.wrpId === w.wrpId), 'credentialMeta+credentialFormat filter');
  const chk = await json(`/wrp/check-intended-use?identifier=${encodeURIComponent(w.wrpId)}&intendedUseIdentifier=${iu.intendedUseIdentifier}`);
  validate('IntendedUseCheckResponse', chk, 'check-intended-use');
  ok(chk.data.isRegistered === (iu.status === 'active' && w.status === 'active'), 'isRegistered');
  const neg = await json(`/wrp/check-intended-use?identifier=${encodeURIComponent(w.wrpId)}&claimPath=no.such.claim`);
  ok(neg.data.isRegistered === false, 'isRegistered false');
  const iuGet = await json(`/intended-uses/${iu.intendedUseIdentifier}`);
  validate('IntendedUseResponse', iuGet, 'GET /intended-uses/{id}');
}
ok((await get('/wrp/check-intended-use')).status === 400, 'check without parameters -> 400');
ok((await get('/wrp/check-intended-use?identifier=nobody')).status === 404, 'check unknown identifier -> 404');
const name = (w.legalPerson?.legalName[0] ?? w.tradeName).toUpperCase().slice(0, 6);
ok((await json(`/wrp?legalName=${encodeURIComponent(name)}`)).data.some((x) => x.wrpId === w.wrpId), 'legalName partial, case-insensitive');
ok((await json(`/wrp?q=${encodeURIComponent(w.wrpId.slice(-8))}`)).summary.matched_wrp_count >= 1, 'q');
ok((await get('/wrp?status=')).status === 400, 'API-5.4.3-04 empty exact value');
ok((await get('/wrp?legalName=')).status === 200, 'API-5.4.3-03 empty partial value ignored');
ok((await get('/wrp?isIntermediary=maybe')).status === 400, 'boolean validation');
const iuPage = await json('/intended-uses?limit=500');
validate('IntendedUsePage', iuPage, 'GET /intended-uses');
const paPage = await json('/provided-attestations?limit=500');
validate('ProvidedAttestationPage', paPage, 'GET /provided-attestations');
console.log(`intended uses: ${iuPage.summary.matched_intended_use_count}, provided attestations: ${paPage.summary.matched_attestation_count}`);

// ---- register states
const snap = await json('/snapshot');
validate('SnapshotStatus', snap, 'GET /snapshot');
const head = Number(snap.log_head_sequence);
const r409 = await get(`/wrp?as_of_sequence=${head + 1}`);
ok(r409.status === 409 && (await r409.json()).latest_as_of_sequence === String(head), '409 with latest_as_of_sequence');
const early = await get('/wrp?as_of_sequence=1&limit=500');
ok(early.headers.get('cache-control')?.includes('immutable'), 'fixed state is immutable');
ok((await early.json()).data.length === 1, 'as_of_sequence=1 contains exactly the first WRP');
const redir = await get(`/wrp?as_of_sequence=${head}&evaluated_at=2027-01-01T00:00:00Z`);
ok(redir.status === 308 && /evaluated_at=\d{4}-/.test(redir.headers.get('location') ?? ''), `308 to canonical URL (${redir.status})`);
const redir2 = await get('/wrp?evaluated_at=2027-01-01T00:00:00Z');
ok(redir2.status === 307, `307 without as_of_sequence (${redir2.status})`);
const future = await (await get(redir.headers.get('location'))).json();
ok(future.snapshot.evaluated_at === new URL(BASE + redir.headers.get('location')).searchParams.get('evaluated_at'), 'canonical evaluated_at reported');

// ---- event log and Merkle tree
const evPage = await json(`/certificate-events?limit=500&through_sequence=${head}`);
validate('EventLogPage', evPage, 'GET /certificate-events');
ok(evPage.data.every((e, i) => e.sequence_number === String(i + 1)), 'sequence numbers 1..n without gaps');
ok(evPage.pagination.next_after_sequence === null || head > 500, 'next_after_sequence null at end');
for (const e of evPage.data.slice(0, 5)) validate('Event', e, 'event');
const ev1 = await json(`/certificate-events/${evPage.data[0].event_id}`);
ok(ev1.sequence_number === '1', 'GET event by id');
const types = await json(`/certificate-events?limit=500&certificate_type=access_certificate`);
ok(types.data.length > 0 && types.data.every((e) => e.event_type !== 'registration_recorded'), 'API-5.6.3-11');
ok((await get(`/certificate-events?through_sequence=${head + 1}`)).status === 400, 'API-5.6.3-12');

const jcs = (v) => v === null || typeof v !== 'object' ? JSON.stringify(v)
  : Array.isArray(v) ? `[${v.map(jcs).join(',')}]`
  : `{${Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + jcs(v[k])).join(',')}}`;
const sha = (...b) => { const h = createHash('sha256'); b.forEach((x) => h.update(x)); return h.digest(); };
const leaf = (e) => sha(Buffer.from([0]), Buffer.from(jcs(e)));
const node = (l, r) => sha(Buffer.from([1]), l, r);
const mth = (hs) => { if (hs.length === 0) return sha(); if (hs.length === 1) return hs[0]; let k = 1; while (k * 2 < hs.length) k *= 2; return node(mth(hs.slice(0, k)), mth(hs.slice(k))); };
const leaves = evPage.data.map(leaf);
const th = await json(`/logs/public-certificates/tree-head?tree_size=${head}`);
validate('TreeHead', th, 'tree head');
ok(th.root_hash === mth(leaves).toString('hex'), 'root hash recomputed from the published events (RFC 6962, RFC 8785)');

// inclusion proof (RFC 9162 2.1.3.2)
const seqN = Math.max(1, Math.floor(head / 3));
const inc = await json(`/logs/public-certificates/proofs/inclusion?sequence_number=${seqN}&tree_size=${head}`);
validate('InclusionProof', inc, 'inclusion proof');
{
  let fn = inc.leaf_index, sn = head - 1, r = Buffer.from(inc.leaf_hash, 'hex');
  for (const p of inc.audit_path.map((x) => Buffer.from(x, 'hex'))) {
    if (sn === 0) { r = null; break; }
    if (fn % 2 === 1 || fn === sn) { r = node(p, r); if (fn % 2 === 0) { while (fn % 2 === 0 && fn !== 0) { fn >>= 1; sn >>= 1; } } }
    else r = node(r, p);
    fn >>= 1; sn >>= 1;
  }
  ok(r && sn === 0 && r.toString('hex') === th.root_hash, 'inclusion proof verifies');
}
// consistency proof (RFC 9162 2.1.4.2)
const m = Math.max(1, Math.floor(head / 2) + 1);
const cons = await json(`/logs/public-certificates/proofs/consistency?first_tree_size=${m}&second_tree_size=${head}`);
validate('ConsistencyProof', cons, 'consistency proof');
{
  const oldRoot = (await json(`/logs/public-certificates/tree-head?tree_size=${m}`)).root_hash;
  let path = cons.consistency_path.map((x) => Buffer.from(x, 'hex'));
  if ((m & (m - 1)) === 0) path = [Buffer.from(oldRoot, 'hex'), ...path];
  let fn = m - 1, sn = head - 1;
  while (fn % 2 === 1) { fn >>= 1; sn >>= 1; }
  let fr = path[0], sr = path[0], good = true;
  for (const c of path.slice(1)) {
    if (sn === 0) { good = false; break; }
    if (fn % 2 === 1 || fn === sn) {
      fr = node(c, fr); sr = node(c, sr);
      if (fn % 2 === 0) while (fn % 2 === 0 && fn !== 0) { fn >>= 1; sn >>= 1; }
    } else sr = node(sr, c);
    fn >>= 1; sn >>= 1;
  }
  ok(good && sn === 0 && fr.toString('hex') === oldRoot && sr.toString('hex') === th.root_hash, 'consistency proof verifies');
}
ok((await fetch(BASE + '/wrp', { method: 'POST' })).status === 405, 'API-5.1.1-05 read-only');

// ---- extensions (not part of EN 319 486)
ok(disc.x_extensions?.export_uri && disc.x_extensions.event_stream_uri && disc.x_extensions.ui_uri, 'discovery lists the extensions');
{
  // certificates are checked against the CAs of the source
  const certs = all.flatMap((x) => x.certificates);
  const by = (r) => certs.filter((c) => c.x_verification?.result === r).length;
  console.log(`certificate check: ${by('verified')} verified, ${by('issuer_unknown')} issuer unknown, ${by('failed')} failed`);
  ok(certs.every((c) => c.x_verification && typeof c.x_verification.subjectMatchesWrp === 'boolean'), 'every certificate has x_verification');
  ok(process.env.EXPECT_ALL_VERIFIED ? by('verified') === certs.length : by('verified') > 0, 'certificates verify against the CAs of the source');
  const ca = await get('/x/source-ca.pem');
  ok(ca.status === 200 && (await ca.text()).includes('BEGIN CERTIFICATE'), '/x/source-ca.pem');

  // source dates
  const withSrc = all.filter((x) => x.x_source);
  ok(withSrc.length === all.length, 'every WRP has x_source');
  ok(withSrc.some((x) => x.x_source.earliestKnownAt && x.x_source.earliestKnownAt < x.firstRegisteredAt), 'earliestKnownAt is before the first observation');
  const uncert = withSrc.flatMap((x) => x.x_source.intendedUses.filter((u) => !u.certificateBacked).map((u) => [x, u]));
  ok(uncert.every(([x, u]) => !x.intendedUses.some((i) => i.intendedUseIdentifier === u.intendedUseId)), 'certificateBacked=false: not in intendedUses');
  ok(all.every((x) => x.services.every((s) => s.intendedUseIds.every((id) => x.x_source.intendedUses.some((u) => u.intendedUseId === id)))), 'every intendedUseId of a service resolves in x_source');
  console.log(`intended uses without registration certificate: ${uncert.length}`);

  // lookup by certificate
  const rcWrp = all.find((x) => x.certificates.some((c) => c.tokenId)) ?? w;
  const c = rcWrp.certificates.find((x) => x.tokenId) ?? rcWrp.certificates[0];
  if (c) {
    const hex = c.certificateFingerprint.slice(8);
    for (const [id, how] of [[c.certificateFingerprint, 'fingerprint'], [hex.toUpperCase(), 'bare hex'], [Buffer.from(hex, 'hex').toString('base64url'), 'base64url'], ...(c.tokenId ? [[c.tokenId, 'jti']] : [])]) {
      const r = await json(`/x/certificates/${encodeURIComponent(id)}`);
      ok(r.data.wrp.wrpId === rcWrp.wrpId && r.data.certificate.certificateFingerprint === c.certificateFingerprint && r.data.events.issued.event_id === c.issuedEventId, `certificate lookup by ${how}`);
    }
    const signed = await get(`/x/certificates/${encodeURIComponent(c.certificateFingerprint)}`, 'application/jwt');
    ok(verifyJws(await signed.text(), 'register-statement+jwt').payload.statement_type === 'x_certificate', 'certificate lookup as signed statement');
  }
  ok((await get('/x/certificates/' + '0'.repeat(64))).status === 404, 'unknown certificate -> 404');

  // download of a register state
  const man = await json('/x/export');
  const f = man.files[0];
  const file = await fetch(f.url.replace(disc.api_base_url, BASE));
  const bytes = Buffer.from(await file.arrayBuffer());
  ok(file.headers.get('cache-control')?.includes('immutable'), 'export file of a fixed state is immutable');
  ok(bytes.length === f.bytes && createHash('sha256').update(bytes).digest('hex') === f.sha256, 'export file matches size and SHA-256 of the manifest');
  const rows = bytes.toString('utf8').trimEnd().split('\n').map((l) => JSON.parse(l));
  ok(rows.length === f.records && rows.length === all.length && rows.every((x, i) => x.wrpId === all[i].wrpId), 'export has every WRP in order');
  ok(verifyJws(await (await get('/x/export', 'application/jwt')).text(), 'register-statement+jwt').payload.files[0].sha256 === f.sha256, 'signed manifest names the same file');

  // event stream: replay from a sequence number
  const ac = new AbortController();
  const sse = await fetch(`${BASE}/x/events/stream?after_sequence=${head - 2}`, { signal: ac.signal });
  ok(sse.headers.get('content-type')?.startsWith('text/event-stream'), 'event stream content type');
  let buf = '';
  const reader = sse.body.getReader();
  const until = Date.now() + 5000;
  while ((buf.match(/\ndata: /g) ?? []).length < 2 && Date.now() < until) buf += Buffer.from((await reader.read()).value ?? []).toString();
  ac.abort();
  const ids = [...buf.matchAll(/^id: (\d+)$/gm)].map((m) => m[1]);
  ok(ids.join() === `${head - 1},${head}`, `event stream replays the events after a sequence number (${ids.join()})`);
  const sent = JSON.parse(/^data: (.*)$/m.exec(buf)[1]);
  ok(sent.event_id === evPage.data[head - 2].event_id, 'stream sends the events as published');

  // for an uptime monitor
  const health = await get('/health');
  const h = await health.json();
  ok(health.status === (h.status === 'ok' ? 200 : 503) && health.headers.get('cache-control') === 'no-store' && 'last_success_at' in h && !!disc.x_extensions.health_uri, `/health (${health.status})`);

  // feed and page
  const feed = await get('/x/feed.atom', null);
  const feedXml = await feed.text();
  ok(feed.headers.get('content-type')?.startsWith('application/atom+xml') && (feedXml.match(/<entry>/g) ?? []).length === Math.min(50, head) && !/<title>[^<]*&(?!#\d+;)/.test(feedXml), 'Atom feed');
  const one = await (await get(`/x/feed.atom?wrp_id=${encodeURIComponent(w.wrpId)}`, null)).text();
  ok(one.includes('<entry>') && [...one.matchAll(/<summary>([^<]*)<\/summary>/g)].every((m) => m[1].includes(w.wrpId.replace(/[<>&"']/g, (ch) => `&#${ch.charCodeAt(0)};`))), 'feed of one WRP');
  const reqFeed = await get('/x/attestation-requests.atom', null);
  ok(reqFeed.status === 200 && reqFeed.headers.get('content-type')?.startsWith('application/atom+xml') && !!disc.x_extensions.attestation_requests_feed_uri, 'feed of new attestation requests');
  ok((await get('/x/attestation-requests.atom?credentialmeta=x', null)).status === 400, 'its unknown parameters are refused');
  const ui = await get('/ui', 'text/html');
  ok(ui.status === 200 && ui.headers.get('content-security-policy')?.includes("default-src 'none'") && (await ui.text()).includes('<main'), 'page for people');
  ok((await get('/', 'text/html')).headers.get('location')?.endsWith('/ui'), 'browsers are sent to the page');
  ok((await get('/', 'application/json')).headers.get('location')?.endsWith('/.well-known/registrar-api'), 'programs are sent to the discovery document');
}

// ---- verification helper against this instance
{
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync } = await import('node:fs');
  const os = await import('node:os');
  const state = `${mkdtempSync(os.tmpdir() + '/api4rpri-verify-')}/head.json`;
  const run = (...args) => {
    try {
      return execFileSync(process.execPath, ['tools/api4rpri-verify.mjs', BASE, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return `EXIT ${e.status} ${e.stderr}`;
    }
  };
  let o = run('audit', '--state', state);
  ok(o.startsWith('OK') && o.includes(`${head} events`), `verify audit: ${o.split('\n')[0]}`);
  o = run('audit', '--state', state);
  ok(o.includes('continues'), 'verify audit: consistency with the previous run');
  ok(run('event', String(seqN)).startsWith('OK'), 'verify event');
  ok(run('statement', '/wrp?status=active&limit=3').startsWith('OK'), 'verify statement');
  ok(run('event', String(head + 5)).startsWith('EXIT 1'), 'verify fails for an event that is not in the log');
}

console.log(`${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);

// Runs test/e2e.mjs against a service of its own, fed by a fake hub with synthetic parties.
//   node test/e2e-local.mjs
// The fake hub has a CA: its certificates are really signed, so that the checks of signatures
// have something to check. Nothing outside this machine is read.
import { spawn } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { MDL, PID, PID_MDOC, mdoc, sd, startHub, use, wrp } from './fake-hub.mjs';

const require = createRequire(import.meta.url);
require('reflect-metadata');
const x509 = require('@peculiar/x509');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'api4rpri-e2e-'));
const DAY = 864e5;
const now = Date.now();
const iso = (days) => new Date(now + days * DAY).toISOString();

// ---- the hub's CA
x509.cryptoProvider.set(webcrypto);
const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const newKeys = () => webcrypto.subtle.generateKey(alg, true, ['sign', 'verify']);
let serial = 1;
const signed = { signingAlgorithm: alg, notBefore: new Date(now - 30 * DAY), notAfter: new Date(now + 700 * DAY) };
const nextSerial = () => (serial++).toString(16).padStart(4, '0');
const caKeys = await newKeys();
const ca = await x509.X509CertificateGenerator.createSelfSigned({
  ...signed, serialNumber: nextSerial(), name: 'C=DE, O=Fake Hub, CN=Fake Hub CA', keys: caKeys,
  extensions: [new x509.BasicConstraintsExtension(true, 0, true), new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign, true)],
});
const issue = (subject, publicKey) =>
  x509.X509CertificateGenerator.create({ ...signed, serialNumber: nextSerial(), subject, issuer: ca.subject, publicKey, signingKey: caKeys.privateKey, extensions: [new x509.BasicConstraintsExtension(false, undefined, true)] });
const rcKeys = await newKeys();
const rcSigner = await issue('C=DE, O=Fake Hub, CN=Fake Hub registration certificates', rcKeys.publicKey);
fs.writeFileSync(path.join(tmp, 'ca.pem'), `${ca.toString('pem')}\n`);

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const listed = (certificateType, mediaType, encoded, extra) => ({ certificateType, status: 'valid', validFrom: iso(-20), validUntil: iso(300), certificate: { mediaType, encoded }, ...extra });
async function accessCertificate(i, extra = {}) {
  const keys = await newKeys();
  const c = await issue([{ C: ['DE'] }, { O: [`WRP ${i} GmbH`] }, { '2.5.4.97': [`DP:DE-du-${i}`] }, { CN: [`WRP ${i}`] }], keys.publicKey);
  return listed('access_certificate', 'application/x-pem-file', c.toString('pem'), extra);
}
async function registrationCertificate(i, useId, creds, extra = {}) {
  const input = `${b64({ alg: 'ES256', typ: 'rc-wrp+jwt', x5c: [Buffer.from(rcSigner.rawData).toString('base64')] })}.${b64({
    sub: `DP:DE-du-${i}`, iat: Math.floor((now - 20 * DAY) / 1000), exp: Math.floor((now + 300 * DAY) / 1000), jti: `rc-${i}-${useId}`, intended_use_id: useId, privacy_policy: `https://wrp${i}.example/privacy`,
    purpose: [{ lang: 'en', value: `Purpose ${useId}` }],
    credentials: creds.map((c) => ({ format: c.format, meta: c.meta.vctValues ? { vct_values: c.meta.vctValues } : { doctype_value: c.meta.doctypeValue }, claim: c.claims })),
  })}`;
  const signature = await webcrypto.subtle.sign(alg, rcKeys.privateKey, Buffer.from(input));
  return listed('registration_certificate', 'application/jwt', `${input}.${Buffer.from(signature).toString('base64url')}`, { tokenId: `rc-${i}-${useId}`, intendedUseId: useId, ...extra });
}

// ---- 17 complete parties (EN 319 486 requires a description and a privacy policy): three pages of the checks, some with two uses, revoked certificates, and uses without a certificate
const revoked = { status: 'revoked', revokedAt: iso(-2), revocationReason: 'cessationOfOperation' };
const parties = await Promise.all(
  Array.from({ length: 17 }, async (_, i) => {
    const creds = [[sd(PID, ['given_name', 'family_name'])], [mdoc(PID_MDOC)], [sd(PID), mdoc(MDL)]][i % 3];
    const more = (days) => ({ createdAt: iso(days), privacyPolicy: `https://wrp${i}.example/privacy` });
    const uses = i === 16 ? [] : [use(`u${i}-1`, creds, more(-25)), ...(i % 4 ? [] : [use(`u${i}-2`, [sd(PID, ['birthdate'])], more(-24))])];
    return wrp(i, uses, [
      await accessCertificate(i),
      ...(i % 5 ? [] : [await accessCertificate(i, revoked)]),
      ...(uses.length && i % 7 !== 3 ? [await registrationCertificate(i, `u${i}-1`, creds)] : []),
    ], {
      serviceDescriptions: [{ lang: 'en', value: `Service ${i}` }],
      ...(i % 6 ? {} : {
        providedAttestations: [{ id: `p${i}`, format: 'dc+sd-jwt', meta: { vctValues: [`urn:example:pass:${i}`] }, createdAt: iso(-22) }],
        supervisoryAuthority: { legalNames: ['Fake Authority'], country: 'DE', email: 'authority@example.org', phone: null, uri: null },
      }),
    });
  }),
);

const hub = await startHub();
hub.publish(parties.slice(0, 16));

// ---- the service
const port = await new Promise((resolve) => {
  const s = http.createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});
const BASE = `http://127.0.0.1:${port}`;
const logFile = path.join(tmp, 'service.log');
const log = fs.openSync(logFile, 'w');
const service = spawn(process.execPath, ['dist/main.js'], {
  cwd: root,
  env: { ...process.env, PORT: String(port), PUBLIC_BASE_URL: BASE, HUB_BASE_URL: hub.url, SOURCE_CA_URLS: '', SOURCE_CA_PATH: path.join(tmp, 'ca.pem'), DATA_DIR: path.join(tmp, 'data'), SYNC_INTERVAL_MS: '1000', NOTIFICATIONS_ENABLED: 'false', NO_COLOR: '1' },
  stdio: ['ignore', log, log],
});
let exited = false;
service.on('exit', () => (exited = true));

async function until(what, test) {
  const end = Date.now() + 30_000;
  for (;;) {
    if (await test().catch(() => false)) return;
    if (exited || Date.now() > end) throw new Error(`the service did not ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const status = async () => (await fetch(`${BASE}/status`)).json();
let code = 1;
try {
  await until('start', async () => (await status()).sync.lastSuccessAt);
  // A second state of the register: a new party, and a certificate that is revoked.
  const last = (await status()).log_head_sequence;
  const [first, ...others] = parties;
  hub.publish([{ ...first, certificates: first.certificates.map((c, i) => (i ? c : { ...c, ...revoked })) }, ...others]);
  await until('read the second state', async () => (await status()).log_head_sequence !== last);
  code = await new Promise((resolve) => spawn(process.execPath, ['test/e2e.mjs'], { cwd: root, env: { ...process.env, BASE, EXPECT_ALL_VERIFIED: '1' }, stdio: 'inherit' }).on('exit', (c) => resolve(c ?? 1)));
} catch (err) {
  console.error(err);
} finally {
  // It must not write any more when its folder is deleted.
  if (!exited) {
    const gone = new Promise((r) => service.once('exit', r));
    service.kill();
    await gone;
  }
  hub.server.close();
}
if (code) console.log(`---- log of the service\n${fs.readFileSync(logFile, 'utf8')}`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(code);

// A fake EUDI Hub for tests: builders for its data, and a server for the current list.
import * as http from 'node:http';

export const PID = 'urn:eudi:pid:de:1';
export const PID_MDOC = 'eu.europa.ec.eudi.pid.1';
export const MDL = 'org.iso.18013.5.1.mDL';
export const sd = (types, claims = ['given_name']) => ({ format: 'dc+sd-jwt', meta: { vctValues: [types].flat() }, claims: claims.map((c) => ({ path: [c] })) });
export const mdoc = (doctype) => ({ format: 'mso_mdoc', meta: { doctypeValue: doctype }, claims: [{ path: [doctype, 'family_name'] }] });
export const use = (id, creds, extra = {}) => ({
  intendedUseId: id, status: 'valid', purpose: [{ lang: 'en', value: `Purpose <${id}>` }], privacyPolicy: null,
  createdAt: '2026-01-01T00:00:00.000Z', revocationDate: null, requestedCredentials: creds, ...extra,
});
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
/** Registration certificate; its claims have the names of EN 319 475. */
export const cert = (i, useId, creds, extra = {}, n = 0) => ({
  certificateType: 'registration_certificate', status: 'valid', validFrom: '', validUntil: '',
  certificate: {
    mediaType: 'application/jwt',
    encoded: `${b64({ alg: 'ES256' })}.${b64({
      sub: `DP:DE-du-${i}`, iat: 1767225600 + n, exp: 4102444800, jti: `rc-${i}-${useId}-${n}`, intended_use_id: useId, purpose: [{ lang: 'en', value: 'Certified' }],
      credentials: creds.map((c) => ({ format: c.format, meta: c.meta.vctValues ? { vct_values: c.meta.vctValues } : { doctype_value: c.meta.doctypeValue }, claim: c.claims })),
    })}.c2ln`,
  },
  ...extra,
});
export const wrp = (i, intendedUses = [], certificates = [], extra = {}) => ({
  id: `id-${i}`, displayName: `WRP & ${i}`, legalNames: [`WRP ${i} GmbH`], country: 'DE',
  identifiers: [
    { typeUri: 'http://data.eudi-hub.de/eudi/id/DatenuebermittlerPseudonymId', value: `du-${i}` },
    { typeUri: 'http://data.eudi-hub.de/eudi/id/Handelsregisternummer', value: `Amtsgericht Köln-HRB-${i}` },
  ],
  infoUris: [], contact: { supportUris: [`https://wrp${i}.example/`], emails: [], phones: [] }, serviceDescriptions: [], entitlements: [],
  isPublicSectorBody: false, supervisoryAuthority: null, status: 'active', providedAttestations: [], intendedUses, certificates, ...extra,
});

/** hub.wrps is what it serves; publish() makes it a new snapshot. */
export async function startHub() {
  const hub = { wrps: [], n: 0, publish(wrps) { hub.wrps = wrps; hub.n++; } };
  hub.server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ snapshot: { syncedAt: new Date(1767225600000 + hub.n * 7200_000).toISOString() }, data: hub.wrps, pagination: { offset: 0, limit: 100, total: hub.wrps.length } }));
  });
  await new Promise((r) => hub.server.listen(0, '127.0.0.1', r));
  hub.url = `http://127.0.0.1:${hub.server.address().port}`;
  return hub;
}

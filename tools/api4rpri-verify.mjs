#!/usr/bin/env node
// Checks what an API4RPRI (EN 319 486 draft V0.0.3) serves, without trusting the server:
// signed statements, the event log and its Merkle tree (IETF RFC 6962 / RFC 9162).
// Needs Node.js 22 or later and nothing else. Usable as a program or as a module.
//
//   node api4rpri-verify.mjs <base-url> <command> [arguments] [options]
//
// Commands
//   statement <path>      fetch a resource as a signed statement and check its signature,
//                         e.g. statement "/wrp?status=active"
//   event <sequence>      check that the event is in the log: inclusion proof against the signed tree head
//   audit                 read the whole log, recompute the tree head and compare it with the signed one,
//                         check every registration record, and (with --state) check that the log
//                         only grew since the last run (consistency proof)
//   certificate <id>      look a certificate up by fingerprint or jti (extension /x/certificates)
//                         and check the signed answer
//
// Options
//   --trust-anchor <file>  PEM of the trust anchor. Without it the trust anchor is read from the
//                          server itself, which only shows that the answers are consistent.
//   --state <file>         where `audit` keeps the last tree head it has checked
//   --json                 print the result as JSON
import { X509Certificate, createHash, verify as cryptoVerify } from 'node:crypto';
import * as fs from 'node:fs';
import { pathToFileURL } from 'node:url';

/* ---------- RFC 8785 and RFC 6962 ---------- */

/** JSON Canonicalization Scheme for the JSON of the event log (no fractions). */
export function jcs(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(jcs).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${jcs(v[k])}`).join(',')}}`;
}
const sha256 = (...parts) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
};
export const leafHash = (event) => sha256(Buffer.from([0]), Buffer.from(jcs(event), 'utf8'));
const nodeHash = (l, r) => sha256(Buffer.from([1]), l, r);

/** Merkle Tree Hash of leaf hashes (RFC 6962, 2.1). */
export function merkleRoot(leaves) {
  if (leaves.length === 0) return sha256();
  let level = leaves;
  // Pairing from the left gives the tree of RFC 6962: an odd node is carried up unchanged.
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? nodeHash(level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return level[0];
}

/** Root that an inclusion proof gives for a leaf (RFC 9162, 2.1.3.2); null if the proof does not fit. */
export function rootFromInclusion(leafIndex, treeSize, leaf, path) {
  if (leafIndex >= treeSize) return null;
  let fn = leafIndex;
  let sn = treeSize - 1;
  let r = leaf;
  for (const p of path) {
    if (sn === 0) return null;
    if (fn % 2 === 1 || fn === sn) {
      r = nodeHash(p, r);
      if (fn % 2 === 0) while (fn % 2 === 0 && fn !== 0) { fn = Math.floor(fn / 2); sn = Math.floor(sn / 2); }
    } else r = nodeHash(r, p);
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 ? r : null;
}

/** True if the proof shows that the tree of size `first` is a prefix of the tree of size `second` (RFC 9162, 2.1.4.2). */
export function consistent(first, second, firstRoot, secondRoot, proof) {
  if (first === second) return proof.length === 0 && firstRoot.equals(secondRoot);
  if (first < 1 || first > second) return false;
  let path = proof;
  if ((first & (first - 1)) === 0) path = [firstRoot, ...path];
  if (path.length === 0) return false;
  let fn = first - 1;
  let sn = second - 1;
  while (fn % 2 === 1) { fn = Math.floor(fn / 2); sn = Math.floor(sn / 2); }
  let fr = path[0];
  let sr = path[0];
  for (const c of path.slice(1)) {
    if (sn === 0) return false;
    if (fn % 2 === 1 || fn === sn) {
      fr = nodeHash(c, fr);
      sr = nodeHash(c, sr);
      if (fn % 2 === 0) while (fn % 2 === 0 && fn !== 0) { fn = Math.floor(fn / 2); sn = Math.floor(sn / 2); }
    } else sr = nodeHash(sr, c);
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 && fr.equals(firstRoot) && sr.equals(secondRoot);
}

/* ---------- signed statements ---------- */

const pemCerts = (pem) => (pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []).map((b) => new X509Certificate(b));

/**
 * Checks a compact JWS as profiled in clause 5.2: ES256, signed with x5c[0],
 * x5c chaining to one of the trust anchors. Returns header and payload; throws otherwise.
 */
export function verifyJws(jws, trustAnchors, expectedTyp) {
  const [h, p, s] = jws.trim().split('.');
  if (!h || !p || !s) throw new Error('not a compact JWS');
  const header = JSON.parse(Buffer.from(h, 'base64url'));
  if (header.alg !== 'ES256') throw new Error(`unexpected alg ${header.alg}`);
  if (expectedTyp && header.typ !== expectedTyp) throw new Error(`typ is ${header.typ}, expected ${expectedTyp}`);
  if (!Array.isArray(header.x5c) || header.x5c.length === 0) throw new Error('no x5c');
  const chain = header.x5c.map((c) => new X509Certificate(Buffer.from(c, 'base64')));
  if (!cryptoVerify('sha256', Buffer.from(`${h}.${p}`), { key: chain[0].publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'))) {
    throw new Error('signature is not valid');
  }
  for (let i = 0; i + 1 < chain.length; i++) {
    if (!chain[i].checkIssued(chain[i + 1]) || !chain[i].verify(chain[i + 1].publicKey)) throw new Error(`x5c[${i}] is not issued by x5c[${i + 1}]`);
  }
  const last = chain[chain.length - 1];
  const anchor = trustAnchors.find((ta) => last.checkIssued(ta) && last.verify(ta.publicKey));
  if (!anchor) throw new Error('x5c does not chain to the trust anchor');
  const at = new Date(header.iat * 1000);
  for (const c of chain) if (at < c.validFromDate || at > c.validToDate) throw new Error(`certificate ${c.subject.replace(/\n/g, ', ')} was not valid at iat`);
  return { header, payload: JSON.parse(Buffer.from(p, 'base64url')), signer: chain[0].subject.replace(/\n/g, ', '), trustAnchor: anchor.fingerprint256 };
}

/* ---------- client ---------- */

export class Api4rpri {
  /** @param {string} baseUrl @param {{trustAnchorPem?: string}} [opts] */
  constructor(baseUrl, opts = {}) {
    this.base = baseUrl.replace(/\/+$/, '');
    this.pinned = !!opts.trustAnchorPem;
    this.anchors = opts.trustAnchorPem ? pemCerts(opts.trustAnchorPem) : undefined;
  }

  async #get(path, accept) {
    const res = await fetch(this.base + path, { headers: { Accept: accept } });
    if (!res.ok) throw new Error(`GET ${path} -> ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res;
  }

  async discovery() {
    this.disc ??= await (await this.#get('/.well-known/registrar-api', 'application/json')).json();
    return this.disc;
  }

  async trustAnchors() {
    if (!this.anchors) {
      const d = await this.discovery();
      // Read through the base URL given, in case the instance is reached under another name.
      const url = d.certificate_authority_uri.startsWith(d.api_base_url) ? this.base + d.certificate_authority_uri.slice(d.api_base_url.length) : d.certificate_authority_uri;
      this.anchors = pemCerts(await (await fetch(url)).text());
    }
    if (this.anchors.length === 0) throw new Error('no trust anchor');
    return this.anchors;
  }

  /** Fetches a resource as a signed statement and checks it against the request made. */
  async statement(path) {
    const jws = await (await this.#get(path, 'application/jwt')).text();
    const v = verifyJws(jws, await this.trustAnchors(), 'register-statement+jwt');
    const d = await this.discovery();
    const url = new URL(path, 'http://x');
    if (v.payload.iss !== d.registry_uri) throw new Error(`iss ${v.payload.iss} is not the register ${d.registry_uri}`);
    if (v.payload.request?.path !== url.pathname) throw new Error(`the statement answers ${v.payload.request?.path}, not ${url.pathname}`);
    const asked = [...url.searchParams.entries()].sort((a, b) => Buffer.compare(Buffer.from(a[0]), Buffer.from(b[0])) || Buffer.compare(Buffer.from(a[1]), Buffer.from(b[1])));
    if (v.payload.request?.query !== new URLSearchParams(asked).toString()) throw new Error('the statement answers other query parameters');
    return v;
  }

  /** The signed tree head of the given size (default: the head of the log). */
  async treeHead(size) {
    const { payload } = await this.statement(`/logs/public-certificates/tree-head${size === undefined ? '' : `?tree_size=${size}`}`);
    return payload;
  }

  /** Events with sequence numbers after `after` up to `through`. */
  async events(after, through) {
    const out = [];
    let cursor = String(after);
    while (cursor !== null && Number(cursor) < through) {
      const page = await (await this.#get(`/certificate-events?limit=500&after_sequence=${cursor}&through_sequence=${through}`, 'application/json')).json();
      out.push(...page.data);
      cursor = page.pagination.next_after_sequence;
    }
    return out;
  }

  /** Checks that the event with this sequence number is in the log under the signed tree head. */
  async verifyEvent(sequence) {
    const head = await this.treeHead();
    const size = Number(head.tree_size);
    if (sequence < 1 || sequence > size) throw new Error(`the log has ${size} events`);
    const [event] = await this.events(sequence - 1, sequence);
    if (!event || event.sequence_number !== String(sequence)) throw new Error('event not served');
    const proof = await (await this.#get(`/logs/public-certificates/proofs/inclusion?sequence_number=${sequence}&tree_size=${size}`, 'application/json')).json();
    const leaf = leafHash(event);
    if (proof.leaf_hash !== leaf.toString('hex')) throw new Error('the leaf hash of the proof is not the hash of the event served');
    const root = rootFromInclusion(sequence - 1, size, leaf, proof.audit_path.map((x) => Buffer.from(x, 'hex')));
    if (!root || root.toString('hex') !== head.root_hash) throw new Error('the inclusion proof does not lead to the signed root');
    return { event, treeHead: head };
  }

  /**
   * Reads the whole log and checks it against the signed tree head. With a
   * previous tree head (from an earlier run) also checks that the log only grew.
   */
  async audit(previous) {
    const head = await this.treeHead();
    const size = Number(head.tree_size);
    const events = await this.events(0, size);
    if (events.length !== size || events.some((e, i) => e.sequence_number !== String(i + 1))) throw new Error('sequence numbers are not 1..n without gaps');
    const root = merkleRoot(events.map(leafHash));
    if (root.toString('hex') !== head.root_hash) throw new Error('the root recomputed from the events is not the signed root');

    const anchors = await this.trustAnchors();
    let records = 0;
    for (const e of events) {
      if (e.event_type !== 'registration_recorded') continue;
      const { payload } = verifyJws(e.registration_record.encoded, anchors, 'wrp-registration+jwt');
      if (payload.sub !== e.wrp_id) throw new Error(`record of event ${e.sequence_number} is about ${payload.sub}, the event about ${e.wrp_id}`);
      records++;
    }

    let grewFrom;
    if (previous) {
      if (previous.log_id !== head.log_id || previous.log_epoch !== head.log_epoch) {
        throw new Error(`the log changed: was ${previous.log_id} epoch ${previous.log_epoch}, is ${head.log_id} epoch ${head.log_epoch}`);
      }
      const first = Number(previous.tree_size);
      if (first > size) throw new Error(`the log shrank from ${first} to ${size} events`);
      if (first > 0) {
        const proof = first === size ? { consistency_path: [] }
          : await (await this.#get(`/logs/public-certificates/proofs/consistency?first_tree_size=${first}&second_tree_size=${size}`, 'application/json')).json();
        const ok = consistent(first, size, Buffer.from(previous.root_hash, 'hex'), root, proof.consistency_path.map((x) => Buffer.from(x, 'hex')));
        if (!ok) throw new Error(`the log of ${size} events does not continue the log of ${first} events checked before`);
        // The proof came from the server; the events read now must give the old root as well.
        if (merkleRoot(events.slice(0, first).map(leafHash)).toString('hex') !== previous.root_hash) throw new Error('events checked before were changed');
      }
      grewFrom = first;
    }
    return {
      treeHead: { log_id: head.log_id, log_epoch: head.log_epoch, tree_size: head.tree_size, root_hash: head.root_hash, timestamp: head.timestamp },
      events: size,
      registrationRecords: records,
      ...(grewFrom === undefined ? {} : { previousTreeSize: grewFrom }),
    };
  }
}

/* ---------- command line ---------- */

async function main(argv) {
  const opts = {};
  const args = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') opts.json = true;
    else if (argv[i] === '--trust-anchor' || argv[i] === '--state') opts[argv[i].slice(2)] = argv[++i];
    else args.push(argv[i]);
  }
  const [base, command, arg] = args;
  if (!base || !command) {
    console.error(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 23).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    return 2;
  }
  const api = new Api4rpri(base, { trustAnchorPem: opts['trust-anchor'] ? fs.readFileSync(opts['trust-anchor'], 'utf8') : undefined });
  const say = (text, result) => console.log(opts.json ? JSON.stringify(result, null, 2) : text);
  const note = () => {
    if (!opts.json && !api.pinned) console.log('Note: the trust anchor was read from the server itself. Pin it with --trust-anchor to check who signed.');
    if (!opts.json && api.disc?.x_mirror) console.log('Note: this is an unofficial mirror. Its signatures show what the mirror published, not what the registrar decided.');
  };

  if (command === 'statement') {
    if (!arg) throw new Error('statement needs a path');
    const v = await api.statement(arg);
    say(`OK  statement ${v.payload.statement_type} signed by ${v.signer} at ${new Date(v.payload.iat * 1000).toISOString()}`, v);
  } else if (command === 'event') {
    const r = await api.verifyEvent(Number(arg));
    say(`OK  event ${arg} (${r.event.event_type}, ${r.event.wrp_id}) is in the log of ${r.treeHead.tree_size} events, root ${r.treeHead.root_hash}`, r);
  } else if (command === 'audit') {
    const previous = opts.state && fs.existsSync(opts.state) ? JSON.parse(fs.readFileSync(opts.state, 'utf8')) : undefined;
    const r = await api.audit(previous);
    if (opts.state) fs.writeFileSync(opts.state, JSON.stringify(r.treeHead, null, 2));
    say(
      `OK  ${r.events} events give the signed root ${r.treeHead.root_hash}\nOK  ${r.registrationRecords} registration records are signed and name their WRP` +
        (r.previousTreeSize === undefined ? '' : `\nOK  the log continues the ${r.previousTreeSize} events checked before`),
      r,
    );
  } else if (command === 'certificate') {
    if (!arg) throw new Error('certificate needs a fingerprint or jti');
    const v = await api.statement(`/x/certificates/${encodeURIComponent(arg)}`);
    const { certificate: c, wrp } = v.payload.data;
    say(`OK  ${c.certificateType} ${c.certificateFingerprint}\n    status ${c.status}${c.revokedAt ? ` since ${c.revokedAt}` : ''}, of ${wrp.tradeName ?? wrp.wrpId} (${wrp.wrpId}, ${wrp.status})` +
      (c.x_verification ? `\n    check against the CAs of the source: ${c.x_verification.result}` : ''), v.payload);
  } else throw new Error(`unknown command ${command}`);
  note();
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`FAILED  ${err.message}`);
      process.exit(1);
    },
  );
}

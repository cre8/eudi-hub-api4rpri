import { Inject, Injectable, Logger } from '@nestjs/common';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { X509Certificate, verify as cryptoVerify } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../config';
import { CertificateVerification } from '../common/types';
import { writeFileAtomic } from '../common/durable';
import { decodeJwsHeader, fingerprint } from '../common/util';
import type { ParsedCertificate } from './mapping';

const JWS_HASH: Record<string, string> = { ES256: 'sha256', ES384: 'sha384', ES512: 'sha512' };

const dn = (s: string): string => s.split('\n').join(', ');

/** Certificates in a file or an HTTP answer: PEM blocks, or one DER certificate. */
function parseCertificates(bytes: Buffer): X509Certificate[] {
  const text = bytes.toString('latin1');
  const blocks = text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  if (blocks) return blocks.map((b) => new X509Certificate(b));
  return [new X509Certificate(bytes)];
}

/**
 * The CA certificates of the source register, and the check of the published
 * certificates against them (extension x_verification, not part of EN 319 486).
 *
 * The check covers the signature only: that an access certificate was issued
 * by one of these CAs, and that a registration certificate was signed with a
 * certificate issued by one of them. Period of validity and revocation are
 * what the certificate status says.
 *
 * CA certificates are only ever added. A result can therefore change from
 * issuer_unknown to verified, never back.
 */
@Injectable()
export class SourceTrustService {
  private readonly log = new Logger(SourceTrustService.name);
  private cas = new Map<string, X509Certificate>();
  private cacheFile!: string;
  private results = new Map<string, CertificateVerification>();
  /** Changes whenever a CA certificate is added. */
  version = 0;

  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  init(): void {
    this.cacheFile = path.join(this.cfg.dataDir, 'source-ca.pem');
    if (fs.existsSync(this.cacheFile)) this.add(parseCertificates(fs.readFileSync(this.cacheFile)), false);
    if (this.cfg.sourceCaPath) this.add(parseCertificates(fs.readFileSync(this.cfg.sourceCaPath)), false);
  }

  private add(certs: X509Certificate[], persist: boolean): number {
    let added = 0;
    for (const c of certs) {
      if (!c.ca) {
        this.log.warn(`Not a CA certificate, ignored: ${dn(c.subject)}`);
        continue;
      }
      const fp = fingerprint(c.raw);
      if (this.cas.has(fp)) continue;
      this.cas.set(fp, c);
      added++;
    }
    if (added) {
      this.version++;
      this.results.clear();
      if (persist) writeFileAtomic(this.cacheFile, this.pem());
    }
    return added;
  }

  /** Reads the CA certificates the source publishes (SOURCE_CA_URLS). Failures are logged, never thrown. */
  async refresh(): Promise<void> {
    for (const url of this.cfg.sourceCaUrls) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const added = this.add(parseCertificates(Buffer.from(await res.arrayBuffer())), true);
        if (added) this.log.log(`${added} CA certificate(s) of the source added from ${url}`);
      } catch (err) {
        this.log.warn(`CA certificates of the source not read from ${url}: ${(err as Error).message}`);
      }
    }
  }

  /** The CA certificates used, as a PEM bundle. */
  pem(): string {
    return [...this.cas.values()].map((c) => c.toString()).join('');
  }

  get count(): number {
    return this.cas.size;
  }

  private issuerOf(cert: X509Certificate): { fp: string; ca: X509Certificate } | 'bad_signature' | undefined {
    let named = false;
    for (const [fp, ca] of this.cas) {
      if (!cert.checkIssued(ca)) continue;
      named = true;
      if (cert.verify(ca.publicKey)) return { fp, ca };
    }
    return named ? 'bad_signature' : undefined;
  }

  verify(p: ParsedCertificate, wrpId: string): CertificateVerification {
    const key = `${p.fingerprint}|${wrpId}`;
    let r = this.results.get(key);
    if (!r) this.results.set(key, (r = this.check(p, wrpId)));
    return r;
  }

  private check(p: ParsedCertificate, wrpId: string): CertificateVerification {
    const subjectMatchesWrp = p.subjectId === wrpId;
    try {
      let cert: X509Certificate;
      let signer: string | undefined;
      if (p.artifact.media_type === 'application/pkix-cert') {
        cert = new X509Certificate(Buffer.from(p.artifact.encoded, 'base64'));
      } else {
        const header = decodeJwsHeader<{ alg?: string; x5c?: string[] }>(p.artifact.encoded);
        const hash = JWS_HASH[header.alg ?? ''];
        if (!hash) return { result: 'failed', reason: `Signature algorithm ${header.alg} is not supported`, subjectMatchesWrp };
        if (!header.x5c?.length) return { result: 'issuer_unknown', reason: 'The registration certificate names no signing certificate (x5c)', subjectMatchesWrp };
        cert = new X509Certificate(Buffer.from(header.x5c[0], 'base64'));
        signer = dn(cert.subject);
        const [h, pl, s] = p.artifact.encoded.split('.');
        const ok = cryptoVerify(hash, Buffer.from(`${h}.${pl}`), { key: cert.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
        if (!ok) return { result: 'failed', reason: 'The signature of the registration certificate is not valid', signer, subjectMatchesWrp };
      }
      const issuer = dn(cert.issuer);
      const found = this.issuerOf(cert);
      const base = { issuer, ...(signer ? { signer } : {}), subjectMatchesWrp };
      if (found === 'bad_signature') return { result: 'failed', reason: 'The signature of the issuing CA is not valid', ...base };
      if (!found) return { result: 'issuer_unknown', reason: 'No CA certificate of the source matches the issuer', ...base };
      return { result: 'verified', ...base, issuerCertificateFingerprint: found.fp };
    } catch (err) {
      return { result: 'failed', reason: `Not checkable: ${(err as Error).message}`, subjectMatchesWrp };
    }
  }
}

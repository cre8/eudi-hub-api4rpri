import { Inject, Injectable, Logger } from '@nestjs/common';
import * as fs from 'node:fs';
import { writeFileAtomic } from '../common/durable';
import * as path from 'node:path';
import {
  KeyObject,
  X509Certificate,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign as nodeSign,
  webcrypto,
} from 'node:crypto';
import * as x509 from '@peculiar/x509';
import { APP_CONFIG, AppConfig } from '../config';
import { b64url, b64urlJson } from '../common/util';

/** id-kp-documentSigning (IETF RFC 9336), required by API-5.2-18. */
const ID_KP_DOCUMENT_SIGNING = '1.3.6.1.5.5.7.3.36';

function pemBlocks(pem: string): string[] {
  return pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
}

function pemToB64Der(pem: string): string {
  return pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');
}

/**
 * Holds the key that signs statements (clause 5.2) and registration records
 * (clause 5.6.2).
 *
 * The middleware is not the registrar. Without SIGNING_KEY_PATH etc. it
 * creates its own local trust anchor and signing certificate on first start,
 * so the signatures prove only that this middleware produced the content.
 */
@Injectable()
export class SignerService {
  private readonly log = new Logger(SignerService.name);
  private key!: KeyObject;
  /** x5c: signing certificate first, then intermediates, no trust anchor. */
  private x5c!: string[];
  private trustAnchorPem!: string;
  private jwk!: Record<string, unknown>;

  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  async init(): Promise<void> {
    if (this.cfg.signingKeyPath && this.cfg.signingChainPath && this.cfg.trustAnchorPath) {
      this.key = createPrivateKey(fs.readFileSync(this.cfg.signingKeyPath));
      this.x5c = pemBlocks(fs.readFileSync(this.cfg.signingChainPath, 'utf8')).map(pemToB64Der);
      this.trustAnchorPem = fs.readFileSync(this.cfg.trustAnchorPath, 'utf8');
      this.log.log('Using configured signing key and certificate chain');
    } else {
      await this.loadOrCreateLocal();
    }
    const signer = new X509Certificate(Buffer.from(this.x5c[0], 'base64'));
    const pub = createPublicKey(signer.publicKey.export({ type: 'spki', format: 'pem' }));
    const jwk = pub.export({ format: 'jwk' }) as Record<string, unknown>;
    if (jwk.crv !== 'P-256') throw new Error('Signing key must be on P-256 (API-5.2-15)');
    this.jwk = { ...jwk, use: 'sig', alg: 'ES256', kid: signer.fingerprint256.replace(/:/g, '').toLowerCase(), x5c: [this.x5c[0]] };
  }

  private async loadOrCreateLocal(): Promise<void> {
    const dir = path.join(this.cfg.dataDir, 'keys');
    const files = { key: path.join(dir, 'signer.key.pem'), chain: path.join(dir, 'signer.chain.pem'), ta: path.join(dir, 'trust-anchor.pem') };
    if (!fs.existsSync(files.key)) {
      fs.mkdirSync(dir, { recursive: true });
      await this.generate(files);
      this.log.warn(`Generated a local trust anchor and signing certificate in ${dir}`);
    }
    this.key = createPrivateKey(fs.readFileSync(files.key));
    this.x5c = pemBlocks(fs.readFileSync(files.chain, 'utf8')).map(pemToB64Der);
    this.trustAnchorPem = fs.readFileSync(files.ta, 'utf8');
  }

  private async generate(files: { key: string; chain: string; ta: string }): Promise<void> {
    const crypto = webcrypto as unknown as Crypto;
    x509.cryptoProvider.set(crypto);
    const alg = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
    const now = new Date();
    const caKeys = (await crypto.subtle.generateKey(alg, true, ['sign', 'verify'])) as CryptoKeyPair;
    const ca = await x509.X509CertificateGenerator.createSelfSigned({
      serialNumber: randomBytes(16).toString('hex').replace(/^[89a-f]/, '1'),
      name: `C=${this.cfg.country}, O=API4RPRI middleware (not the registrar), CN=API4RPRI middleware local trust anchor`,
      notBefore: now,
      notAfter: new Date(now.getTime() + 10 * 365 * 86400_000),
      signingAlgorithm: alg,
      keys: caKeys,
      extensions: [
        new x509.BasicConstraintsExtension(true, 0, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
        await x509.SubjectKeyIdentifierExtension.create(caKeys.publicKey),
      ],
    });
    const sKeys = (await crypto.subtle.generateKey(alg, true, ['sign', 'verify'])) as CryptoKeyPair;
    const signer = await x509.X509CertificateGenerator.create({
      serialNumber: randomBytes(16).toString('hex').replace(/^[89a-f]/, '1'),
      subject: `C=${this.cfg.country}, O=API4RPRI middleware (not the registrar), CN=API4RPRI statement signer`,
      issuer: ca.subject,
      notBefore: now,
      notAfter: new Date(now.getTime() + 2 * 365 * 86400_000),
      signingAlgorithm: alg,
      publicKey: sKeys.publicKey,
      signingKey: caKeys.privateKey,
      extensions: [
        new x509.BasicConstraintsExtension(false, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension([ID_KP_DOCUMENT_SIGNING], false),
        await x509.SubjectKeyIdentifierExtension.create(sKeys.publicKey),
        await x509.AuthorityKeyIdentifierExtension.create(caKeys.publicKey),
      ],
    });
    const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', sKeys.privateKey));
    const keyPem = `-----BEGIN PRIVATE KEY-----\n${pkcs8.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;
    // The key goes last: its presence means the set is complete (loadOrCreateLocal checks for it).
    writeFileAtomic(files.ta, ca.toString('pem') + '\n');
    writeFileAtomic(files.chain, signer.toString('pem') + '\n');
    writeFileAtomic(files.key, keyPem, 0o600);
  }

  /** JAdES B-B compact JWS as profiled in API-5.2-01 to API-5.2-06. */
  signJws(typ: string, payload: Record<string, unknown>, iat: number): string {
    const header = { alg: 'ES256', typ, x5c: this.x5c, iat };
    const input = `${b64urlJson(header)}.${b64urlJson(payload)}`;
    const sig = nodeSign('sha256', Buffer.from(input), { key: this.key, dsaEncoding: 'ieee-p1363' });
    return `${input}.${b64url(sig)}`;
  }

  trustAnchor(): string {
    return this.trustAnchorPem;
  }

  jwks(): { keys: Record<string, unknown>[] } {
    return { keys: [this.jwk] };
  }
}

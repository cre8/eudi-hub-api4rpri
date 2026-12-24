import { Injectable } from '@nestjs/common';
import { LookupAddress, lookup as dnsLookup } from 'node:dns';
import * as https from 'node:https';
import { BlockList, LookupFunction, isIP } from 'node:net';

const TIMEOUT_MS = 10_000;
const MAX_ANSWER = 4096;

const special = new BlockList();
for (const net of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
]) {
  const [a, p] = net.split('/');
  special.addSubnet(a, Number(p), 'ipv4');
}
// Within the global unicast range: protocol assignments and Teredo, documentation, 6to4.
for (const [a, p] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) special.addSubnet(a, p, 'ipv6');
const globalUnicast = new BlockList();
globalUnicast.addSubnet('2000::', 3, 'ipv6');

/** The address is on the public internet: not this host, not its networks, not a special range. */
export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) return !special.check(address, 'ipv4');
  return isIP(address) === 6 && globalUnicast.check(address, 'ipv6') && !special.check(address, 'ipv6');
}

/** Why a webhook URL is not accepted; undefined if it is. */
export function urlProblem(raw: string): string | undefined {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'url is not a URL';
  }
  if (u.protocol !== 'https:') return 'url must use https';
  if (u.port !== '') return 'url must use port 443';
  if (u.username || u.password) return 'url must not contain a user name or password';
  if (u.hash) return 'url must not contain a fragment';
  if (isIP(u.hostname.replace(/^\[|\]$/g, ''))) return 'url must name a host, not an IP address';
  return undefined;
}

/** A failed delivery. The message is shown to the subscriber and says nothing about this server's network. */
export class WebhookError extends Error {}

/** How the client reaches hosts. Replaced in tests, which have no public addresses. */
@Injectable()
export class WebhookNetwork {
  readonly port: number = 443;
  readonly ca?: string;

  resolve(host: string, cb: (err: Error | null, addresses: LookupAddress[]) => void): void {
    dnsLookup(host, { all: true }, cb);
  }

  allowed(address: string): boolean {
    return isPublicAddress(address);
  }
}

/** Sends JSON to addresses that strangers entered. */
@Injectable()
export class WebhookClient {
  constructor(private readonly net: WebhookNetwork) {}

  /**
   * Used by the connection itself, so the address that was checked is the
   * address connected to, whatever DNS answers a moment later.
   */
  private readonly lookup: LookupFunction = (host, options, cb) => {
    this.net.resolve(host, (err, addresses) => {
      if (err) return cb(err, '', 0);
      if (!addresses.length || !addresses.every((a) => this.net.allowed(a.address))) return cb(new Error('address not allowed'), '', 0);
      if (options.all) return cb(null, addresses as never);
      cb(null, addresses[0].address, addresses[0].family);
    });
  };

  /** POSTs the body and returns the start of the answer. Redirects are not followed. */
  post(url: string, body: string, headers: Record<string, string>): Promise<string> {
    const problem = urlProblem(url);
    if (problem) return Promise.reject(new WebhookError(problem));
    return new Promise((resolve, reject) => {
      const unreachable = () => reject(new WebhookError('the endpoint could not be reached or did not answer in time'));
      const req = https.request(
        url,
        {
          method: 'POST',
          port: this.net.port,
          ca: this.net.ca,
          agent: false,
          lookup: this.lookup,
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'eudi-hub-api4rpri', ...headers },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          let text = '';
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            req.destroy();
            if (status >= 200 && status < 300) resolve(text);
            else reject(new WebhookError(`the endpoint answered with status ${status}`));
          };
          res.setEncoding('utf8');
          res.on('data', (d: string) => {
            text += d;
            if (text.length >= MAX_ANSWER) finish();
          });
          res.on('end', finish);
          res.on('error', () => !done && unreachable());
        },
      );
      req.on('error', unreachable);
      req.end(body);
    });
  }
}

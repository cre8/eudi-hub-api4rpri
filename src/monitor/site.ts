import type { NextFunction, Request, RequestHandler, Response } from 'express';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { type Body, sendBody } from '../common/body';
import { sha256Hex } from '../common/util';
import type { MonitorConfig } from '../config';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};
const COMPRESSED = new Set(['.png', '.woff2']);

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

/** What the pages use of /x: the analysis (contract.ts), the files and feeds for people, and the subscriptions. */
const API = /^\/api\/((?:vocabulary|stats\/[a-z]+|uses|search|search\/options|search\.csv|changes|quality|quality\/findings|parties\/[^/]+|attestation-requests\.atom)(?:\?.*)?)$/;
const SUBSCRIPTIONS = /^\/api\/(subscriptions(?:\/[^/?]+(?:\/(?:confirm|unsubscribe))?)?(?:\?.*)?)$/;

interface SiteFile {
  body: Body;
  type: string;
  compress: boolean;
  cacheControl: string;
}

/** All files of the site by path. There are few and small ones, and what is not in this map cannot be asked for. */
function readSite(dir: string): Map<string, SiteFile> {
  if (!fs.existsSync(path.join(dir, 'index.html'))) throw new Error(`MONITOR_URL is set, but ${dir} has no site: run "npm ci && npm run build" in monitor/`);
  const files = new Map<string, SiteFile>();
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const url = `/${path.relative(dir, file).split(path.sep).join('/')}`;
    const ext = path.extname(entry.name);
    const bytes = fs.readFileSync(file);
    files.set(url, {
      body: { bytes, hash: sha256Hex(bytes) },
      type: TYPES[ext] ?? 'application/octet-stream',
      compress: !COMPRESSED.has(ext),
      // The names under /assets have a hash of the content in them.
      cacheControl: url.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
  }
  files.set('/', files.get('/index.html')!);
  return files;
}

const hostOf = (req: Request): string => (req.headers.host ?? '').replace(/:\d+$/, '').replace(/\.$/, '').toLowerCase();

/**
 * Serves the EUDI Hub Monitor (monitor/) on its own host name, with the analysis under /api.
 * Requests for any other host name are not touched, and the API4RPRI is not on this one.
 */
export function monitorSite({ hostname, dir, privacy }: MonitorConfig, withSubscriptions = false): RequestHandler {
  const files = readSite(dir);
  const notFound = files.get('/404.html');

  return (req: Request, res: Response, next: NextFunction): void => {
    if (hostOf(req) !== hostname) return next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    const subscriptions = withSubscriptions ? SUBSCRIPTIONS.exec(req.url) : null;
    if (subscriptions) {
      req.url = `/x/${subscriptions[1]}`;
      return next(); // which methods there are is up to that resource
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.status(405).set({ Allow: 'GET, HEAD', 'Cache-Control': 'no-store' }).json({ error: 'method_not_allowed', message: 'Only GET and HEAD' });
      return;
    }
    const api = API.exec(req.url);
    if (api) {
      req.url = `/x/${api[1]}`;
      return next();
    }
    if (req.path === '/api/privacy' && privacy) {
      res.set('Cache-Control', 'public, max-age=300').json(privacy);
      return;
    }
    if (req.path.startsWith('/api/')) {
      res.status(404).set('Cache-Control', 'no-store').json({ error: 'not_found', message: 'There is no such resource' });
      return;
    }
    const file = files.get(req.path);
    if (file) return sendBody(req, res, file.body, file.type, file);
    res.status(404).set({ 'Cache-Control': 'no-store', 'Content-Type': TYPES['.html'] }).end(notFound?.body.bytes ?? 'Not found');
  };
}

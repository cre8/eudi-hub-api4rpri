import type { Request, Response } from 'express';
import { gzipSync } from 'node:zlib';

/** Smaller answers are not worth compressing. */
const GZIP_FROM = 1024;

/** An answer as it is sent. */
export interface Body {
  bytes: Buffer;
  hash: string;
  gzip?: Buffer;
}

export function gzipOf(b: Body): Buffer | undefined {
  if (b.bytes.length < GZIP_FROM) return undefined;
  return (b.gzip ??= gzipSync(b.bytes));
}

/** `compress: false` for what is compressed already. */
export interface SendOptions {
  cacheControl: string;
  headers?: Record<string, string>;
  compress?: boolean;
}

/** Sends a body, compressed if the client takes that, or 304 when it has the body already. */
export function sendBody(req: Request, res: Response, body: Body, type: string, { cacheControl, headers = {}, compress = true }: SendOptions): void {
  const gzip = compress && req.acceptsEncodings('gzip') ? gzipOf(body) : undefined;
  // Compressed and plain are two representations, and a strong ETag names one.
  const etag = `"${body.hash}${gzip ? '-gzip' : ''}"`;
  res.setHeader('Cache-Control', cacheControl);
  if (compress) res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('ETag', etag);
  const known = (req.header('if-none-match') ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
  if (known.includes(etag) || known.includes('*')) {
    res.status(304).end();
    return;
  }
  res.status(200).setHeader('Content-Type', type);
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  if (gzip) res.setHeader('Content-Encoding', 'gzip');
  res.setHeader('Content-Length', (gzip ?? body.bytes).length);
  res.end(gzip ?? body.bytes);
}

import { createHash } from 'node:crypto';

/**
 * JSON Canonicalization Scheme (IETF RFC 8785) for the JSON values used in
 * this application (strings, booleans, null, integers, arrays, objects).
 */
export function jcs(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new Error('JCS: non-finite number');
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(jcs).join(',') + ']';
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort(); // UTF-16 code unit order, as RFC 8785 requires
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + jcs(obj[k])).join(',') + '}';
}

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Fingerprint as specified in API-5.6.1-03. */
export function fingerprint(bytes: string | Buffer): string {
  return 'sha-256:' + sha256Hex(bytes);
}

/** Comparison in UTF-8 byte order (OVR-C.7-01). */
export function cmpUtf8(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function cmpKeys(a: string[], b: string[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    const c = cmpUtf8(a[i], b[i]);
    if (c !== 0) return c;
  }
  return 0;
}

/**
 * Normalisation for partial matching (API-5.4.3-01): NFKC followed by full
 * case folding. Full case folding is approximated by upper-casing and then
 * lower-casing, which maps for example "ß" to "ss".
 */
export function fold(s: string): string {
  return s.normalize('NFKC').toUpperCase().toLowerCase().normalize('NFKC');
}

export function partialMatch(haystack: string | undefined | null, needleFolded: string): boolean {
  return haystack != null && fold(haystack).includes(needleFolded);
}

/** RFC 3339 date-time in UTC with millisecond precision. */
export function isoMs(t: number | Date): string {
  return new Date(t).toISOString();
}

export function isoDate(t: number | Date | string): string {
  return new Date(t).toISOString().slice(0, 10);
}

export function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64url');
}

export function b64urlJson(v: unknown): string {
  return b64url(JSON.stringify(v));
}

export function decodeJwsPayload<T = Record<string, unknown>>(jws: string): T {
  const parts = jws.split('.');
  if (parts.length !== 3) throw new Error('not a compact JWS');
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as T;
}

export function decodeJwsHeader<T = Record<string, unknown>>(jws: string): T {
  return JSON.parse(Buffer.from(jws.split('.')[0], 'base64url').toString('utf8')) as T;
}

export function asArray<T>(v: T | T[] | undefined | null): T[] {
  if (v == null) return [];
  return Array.isArray(v) ? v : [v];
}

export function uniq<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

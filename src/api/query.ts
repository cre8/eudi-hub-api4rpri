import type { Request } from 'express';
import { ApiError } from '../common/api-error';
import { fold } from '../common/util';

/**
 * Query parameters of a request, read from the raw URL so that the request
 * claim of a signed statement (API-5.2-12) states exactly what was asked.
 */
export class Query {
  readonly params: URLSearchParams;
  readonly path: string;

  constructor(req: Request) {
    const url = new URL(req.originalUrl, 'http://x');
    this.params = url.searchParams;
    this.path = url.pathname;
  }

  /** Rejects parameters given more than once. */
  str(name: string): string | undefined {
    const all = this.params.getAll(name);
    if (all.length > 1) throw new ApiError(400, `Parameter ${name} is given more than once`);
    return all[0];
  }

  /** Text parameter with partial matching: an empty value is ignored (API-5.4.3-03). Returns the folded value. */
  partial(name: string): string | undefined {
    const v = this.str(name);
    return v === undefined || v === '' ? undefined : fold(v);
  }

  /** Parameter with exact matching: an empty value is an error (API-5.4.3-04). */
  exact(name: string): string | undefined {
    const v = this.str(name);
    if (v === '') throw new ApiError(400, `Parameter ${name} must not be empty`);
    return v;
  }

  oneOf<T extends string>(name: string, values: readonly T[]): T | undefined {
    const v = this.exact(name);
    if (v !== undefined && !values.includes(v as T)) throw new ApiError(400, `Parameter ${name} must be one of ${values.join(', ')}`);
    return v as T | undefined;
  }

  bool(name: string): boolean | undefined {
    const v = this.oneOf(name, ['true', 'false'] as const);
    return v === undefined ? undefined : v === 'true';
  }

  seq(name: string): bigint | undefined {
    const v = this.exact(name);
    if (v === undefined) return undefined;
    if (!/^[0-9]+$/.test(v)) throw new ApiError(400, `Parameter ${name} must be a string of decimal digits`);
    return BigInt(v);
  }

  /** Page size (API-5.4.4-02). */
  limit(def: number, max: number): number {
    const v = this.exact('limit');
    if (v === undefined) return def;
    if (!/^[0-9]+$/.test(v) || Number(v) < 1) throw new ApiError(400, 'limit must be a positive integer');
    return Math.min(Number(v), max);
  }

  /** Stable key of the given filter parameters, to bind cursors to them. */
  filterKey(names: readonly string[]): string {
    return names
      .filter((n) => this.params.has(n))
      .map((n) => `${n}=${this.params.getAll(n).join('\u0000')}`)
      .join('&');
  }

  /** Query string with some parameters replaced, in the original order otherwise. */
  withReplaced(repl: Record<string, string | undefined>): string {
    const p = new URLSearchParams(this.params);
    for (const [k, v] of Object.entries(repl)) {
      if (v === undefined) p.delete(k);
      else p.set(k, v);
    }
    return p.toString();
  }

  /** Serialisation for the request claim (API-5.2-12). */
  serialised(): string {
    const pairs = [...this.params.entries()];
    const cmp = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
    pairs.sort((a, b) => cmp(a[0], b[0]) || cmp(a[1], b[1]));
    return new URLSearchParams(pairs).toString();
  }
}

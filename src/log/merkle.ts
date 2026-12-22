import { createHash } from 'node:crypto';

/** Merkle Tree Hash, audit paths and consistency proofs of IETF RFC 6962, clause 2.1. */

const h = (...parts: Buffer[]): Buffer => {
  const hash = createHash('sha256');
  for (const p of parts) hash.update(p);
  return hash.digest();
};

export const leafHash = (leafInput: Buffer): Buffer => h(Buffer.from([0x00]), leafInput);
const nodeHash = (l: Buffer, r: Buffer): Buffer => h(Buffer.from([0x01]), l, r);

/** Largest power of two smaller than n (n > 1). */
function split(n: number): number {
  let k = 1;
  while (k << 1 < n) k <<= 1;
  return k;
}

export class MerkleTree {
  private readonly cache = new Map<string, Buffer>();

  constructor(private readonly leaves: Buffer[] /* leaf hashes */) {}

  get size(): number {
    return this.leaves.length;
  }

  push(leafHashValue: Buffer): void {
    this.leaves.push(leafHashValue);
  }

  leaf(i: number): Buffer {
    return this.leaves[i];
  }

  /** MTH(D[start:start+n]). Subtrees of full power-of-two size never change and are cached. */
  mth(start: number, n: number): Buffer {
    if (n === 0) return h();
    if (n === 1) return this.leaves[start];
    const key = `${start}:${n}`;
    const isPerfect = (n & (n - 1)) === 0;
    if (isPerfect) {
      const c = this.cache.get(key);
      if (c) return c;
    }
    const k = split(n);
    const v = nodeHash(this.mth(start, k), this.mth(start + k, n - k));
    if (isPerfect) this.cache.set(key, v);
    return v;
  }

  root(n: number): Buffer {
    return this.mth(0, n);
  }

  /** PATH(m, D[0:n]) */
  auditPath(m: number, n: number): Buffer[] {
    const path = (m: number, start: number, n: number): Buffer[] => {
      if (n <= 1) return [];
      const k = split(n);
      return m < k
        ? [...path(m, start, k), this.mth(start + k, n - k)]
        : [...path(m - k, start + k, n - k), this.mth(start, k)];
    };
    return path(m, 0, n);
  }

  /** PROOF(m, D[0:n]) */
  consistency(m: number, n: number): Buffer[] {
    const subproof = (m: number, start: number, n: number, b: boolean): Buffer[] => {
      if (m === n) return b ? [] : [this.mth(start, n)];
      const k = split(n);
      return m <= k
        ? [...subproof(m, start, k, b), this.mth(start + k, n - k)]
        : [...subproof(m - k, start + k, n - k, false), this.mth(start, k)];
    };
    if (m === n || m === 0) return [];
    return subproof(m, 0, n, true);
  }
}

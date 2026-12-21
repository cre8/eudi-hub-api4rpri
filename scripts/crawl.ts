/**
 * Fetches every relying party from the EUDI Hub transparency API and stores the result
 * as data/snapshots/<sync date>.json. The register is refreshed once a night; a crawl
 * of a sync that is already stored changes nothing.
 *
 * Certificates are stored without their encoded body, only with its SHA-256, so that a
 * year of nightly snapshots stays small. Fetch the live API for the certificates themselves.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RawRelyingParty, Snapshot } from '../src/lib/types.ts';

const SOURCE = process.env.HUB_API ?? 'https://api.eudi-hub.gov.de/transparency/v1/wallet-relying-parties';
const PAGE_SIZE = 100;
const MAX_PAGES = 500;
const OUT_DIR = join(import.meta.dirname, '..', 'data', 'snapshots');

interface Page {
  snapshot: { syncedAt: string };
  data: RawRelyingParty[];
  pagination: { total: number; offset: number; limit: number };
}

async function fetchPage(offset: number): Promise<Page> {
  const url = new URL(SOURCE);
  url.searchParams.set('limit', String(PAGE_SIZE));
  url.searchParams.set('offset', String(offset));
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'eudi-hub-transparency-crawler' },
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) return (await res.json()) as Page;
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      const wait = Number(res.headers.get('retry-after')) || 5 * attempt;
      console.warn(`${res.status} for offset ${offset}, retrying in ${wait}s`);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    throw new Error(`${url} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
}

async function crawl(): Promise<{ syncedAt: string; total: number; data: RawRelyingParty[] }> {
  const first = await fetchPage(0);
  const { syncedAt } = first.snapshot;
  const total = first.pagination.total;
  const byId = new Map(first.data.map((r) => [r.id, r]));
  for (let page = 1, offset = first.data.length; offset < total; page++, offset += PAGE_SIZE) {
    if (page >= MAX_PAGES) throw new Error(`Stopped after ${MAX_PAGES} pages`);
    await new Promise((r) => setTimeout(r, 1100)); // 60 requests a minute
    const next = await fetchPage(offset);
    if (next.snapshot.syncedAt !== syncedAt) throw new Error('The register was refreshed during the crawl; run again');
    if (next.data.length === 0) break;
    for (const r of next.data) byId.set(r.id, r);
  }
  if (byId.size !== total) throw new Error(`Expected ${total} relying parties, got ${byId.size}`);
  return { syncedAt, total, data: [...byId.values()] };
}

function stripCertificates(r: RawRelyingParty): RawRelyingParty {
  return {
    ...r,
    certificates: (r.certificates ?? []).map((c) => {
      const { encoded, ...rest } = c.certificate ?? {};
      return {
        ...c,
        certificate: { ...rest, sha256: encoded ? createHash('sha256').update(encoded).digest('hex') : undefined },
      };
    }),
  };
}

const { syncedAt, total, data } = await crawl();
const date = syncedAt.slice(0, 10);
const file = join(OUT_DIR, `${date}.json`);
const sorted = data.map(stripCertificates).sort((a, b) => a.id.localeCompare(b.id));

if (existsSync(file)) {
  const stored = JSON.parse(await readFile(file, 'utf8')) as Snapshot;
  if (stored.syncedAt === syncedAt && JSON.stringify(stored.data) === JSON.stringify(sorted)) {
    console.log(`Sync ${syncedAt} is already stored in ${file}`);
    process.exit(0);
  }
}

const snapshot: Snapshot = { syncedAt, crawledAt: new Date().toISOString(), source: SOURCE, total, data: sorted };
await mkdir(OUT_DIR, { recursive: true });
await writeFile(file, `${JSON.stringify(snapshot, null, 1)}\n`);
console.log(`Stored ${total} relying parties from sync ${syncedAt} in ${file}`);

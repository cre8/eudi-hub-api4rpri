/**
 * Turns the stored snapshots into public/data/register.json, the one file the viewer loads:
 * the latest register normalised, the events found in it and between snapshots, and the
 * data quality findings.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CLAIM_ALIASES, FAMILIES, shortType } from '../src/lib/aliases.ts';
import { registerEvents, snapshotChanges } from '../src/lib/history.ts';
import { normalizeRelyingParty } from '../src/lib/normalize.ts';
import { qualityIssues } from '../src/lib/quality.ts';
import type { Family, Register, RelyingParty, Snapshot } from '../src/lib/types.ts';

const root = join(import.meta.dirname, '..');
const snapshotDir = join(root, 'data', 'snapshots');
const outFile = join(root, 'public', 'data', 'register.json');

const files = (await readdir(snapshotDir)).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
if (files.length === 0) throw new Error(`No snapshots in ${snapshotDir}; run npm run crawl first`);

const snapshots: { date: string; syncedAt: string; rps: RelyingParty[] }[] = [];
for (const f of files) {
  const s = JSON.parse(await readFile(join(snapshotDir, f), 'utf8')) as Snapshot;
  snapshots.push({ date: f.slice(0, 10), syncedAt: s.syncedAt, rps: s.data.map(normalizeRelyingParty) });
}
const latest = snapshots.at(-1)!;

const changes = snapshots.slice(1).flatMap((s, i) => snapshotChanges(snapshots[i]!.rps, s.rps, s.syncedAt));
const events = [...registerEvents(latest.rps, latest.syncedAt), ...changes].sort((a, b) => b.at.localeCompare(a.at));

// Types without a family become families of their own, so the viewer has one list to read.
const families: Family[] = FAMILIES.map((f) => ({ ...f }));
const known = new Set(families.map((f) => f.id));
for (const rp of latest.rps) {
  for (const c of [...rp.uses.flatMap((u) => u.credentials), ...rp.provides]) {
    if (!known.has(c.family)) {
      known.add(c.family);
      families.push({ id: c.family, label: shortType(c.type), types: [c.type] });
    }
  }
}

const claimAliases: Record<string, string> = {};
for (const [family, map] of Object.entries(CLAIM_ALIASES)) {
  for (const [from, to] of Object.entries(map)) claimAliases[`${family}|${from}`] = to;
}

const register: Register = {
  syncedAt: latest.syncedAt,
  generatedAt: new Date().toISOString(),
  snapshots: snapshots.map((s) => s.date),
  families,
  claimAliases,
  rps: latest.rps.sort((a, b) => a.name.localeCompare(b.name, 'de')),
  events,
  quality: qualityIssues(latest.rps),
};

await mkdir(join(root, 'public', 'data'), { recursive: true });
await writeFile(outFile, JSON.stringify(register));
console.log(
  `register.json: ${register.rps.length} relying parties, ${events.length} events, ${register.quality.length} findings, ${snapshots.length} snapshots`,
);

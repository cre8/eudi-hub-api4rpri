import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Analytics } from './analytics.ts';
import { ecosystemGraph, spread } from './graph.ts';
import type { Register, RelyingParty } from './types.ts';

const party = (id: string, issues: string[], asks: string[]) =>
  ({
    id,
    name: id,
    provides: issues.map((family) => ({ family, type: family, format: 'dc+sd-jwt' })),
    uses: asks.map((family) => ({ credentials: [{ family, type: family, format: 'dc+sd-jwt', claims: [] }] })),
  }) as unknown as RelyingParty;

const graphOf = (...rps: RelyingParty[]) => {
  const ids = new Set(rps.flatMap((r) => [...r.provides.map((p) => p.family), ...r.uses.flatMap((u) => u.credentials.map((c) => c.family))]));
  const families = [...ids, 'unused'].map((id) => ({ id, label: id, types: [id] }));
  return ecosystemGraph(new Analytics({ rps, families } as unknown as Register));
};

test('connects issuers and askers to a credential, once per party', () => {
  const g = graphOf(party('issuer', ['pid'], []), party('shop', [], ['pid', 'pid']));
  assert.deepEqual(g.edges, [
    { rpId: 'issuer', family: 'pid', kind: 'issues' },
    { rpId: 'shop', family: 'pid', kind: 'asks' },
  ]);
  assert.deepEqual(g.credentials.map((c) => c.id), ['pid']);
});

test('a party that issues and asks is in both columns; one without credentials is unlinked', () => {
  const g = graphOf(party('uni', ['student-id'], ['student-id']), party('idle', [], []));
  assert.deepEqual(g.issuers.map((n) => n.id), ['uni']);
  assert.deepEqual(g.consumers.map((n) => n.id), ['uni']);
  assert.deepEqual(g.unlinked, ['idle']);
});

test('credentials nobody asks for come first, above the ones in demand', () => {
  const g = graphOf(party('shop', [], ['pid']), party('city', ['pass'], []));
  assert.deepEqual(g.credentials.map((c) => c.id), ['pass', 'pid']);
  assert.ok(g.credentials[0]!.y < g.credentials[1]!.y);
  assert.ok(g.credentials.every((c) => c.y > 0 && c.y < g.height));
});

test('an empty register gives an empty graph', () => {
  assert.deepEqual(graphOf(), { issuers: [], credentials: [], consumers: [], edges: [], unlinked: [], height: 0 });
});

test('spread keeps the gap and stays inside the height', () => {
  assert.deepEqual(spread([50, 50, 50], 20, 100), [50, 70, 90]);
  assert.deepEqual(spread([95, 95], 20, 100), [70, 90]);
  assert.deepEqual(spread([0, 0], 20, 100), [10, 30]);
});

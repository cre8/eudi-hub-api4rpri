import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ecosystemChart } from '../ui/graph.ts';
import type { EcosystemStats } from './contract.ts';
import { ecosystemGraph, spread } from './graph.ts';
import { Vocabulary } from './vocabulary.ts';

const party = (id: string, issues: string[], asks: string[]) => ({ id, issues, asks });

/** The answer of /x/stats/ecosystem for some parties, as far as the layout reads it. */
const statsOf = (...rps: ReturnType<typeof party>[]): Pick<EcosystemStats, 'families' | 'graph'> => {
  const ids = [...new Set(rps.flatMap((r) => [...r.issues, ...r.asks])), 'unused'];
  const none = { total: 0, items: [] };
  const families = ids.map((id) => {
    const requestedBy = rps.filter((r) => r.asks.includes(id)).length;
    return { id, requestedBy, uses: requestedBy, providedBy: rps.filter((r) => r.issues.includes(id)).length, issuers: none, askers: none };
  });
  const edges = rps.flatMap((r, i) => [
    ...[...new Set(r.issues)].map((family) => ({ party: i, family, kind: 'issues' as const })),
    ...[...new Set(r.asks)].map((family) => ({ party: i, family, kind: 'asks' as const })),
  ]);
  return { families: families.sort((a, b) => b.requestedBy - a.requestedBy), graph: { parties: rps.map(({ id }) => ({ id, name: id })), edges, hidden: 0, unlinked: none } };
};
const graphOf = (...rps: ReturnType<typeof party>[]) => ecosystemGraph(statsOf(...rps));

test('connects issuers and askers to a credential, once per party', () => {
  const g = graphOf(party('shop', [], ['pid', 'pid']), party('issuer', ['pid'], []));
  assert.deepEqual(g.edges, [
    { rpId: 'issuer', family: 'pid', kind: 'issues' },
    { rpId: 'shop', family: 'pid', kind: 'asks' },
  ]);
  assert.deepEqual(g.credentials.map((c) => c.id), ['pid']);
});

test('a party that issues and asks is in both columns; one without credentials is in none', () => {
  const g = graphOf(party('uni', ['student-id'], ['student-id']), party('idle', [], []));
  assert.deepEqual(g.issuers.map((n) => n.id), ['uni']);
  assert.deepEqual(g.consumers.map((n) => n.id), ['uni']);
});

test('credentials nobody asks for come first, above the ones in demand', () => {
  const g = graphOf(party('shop', [], ['pid']), party('city', ['pass'], []));
  assert.deepEqual(g.credentials.map((c) => c.id), ['pass', 'pid']);
  assert.ok(g.credentials[0]!.y < g.credentials[1]!.y);
  assert.ok(g.credentials.every((c) => c.y > 0 && c.y < g.height));
});

test('a credential whose parties are all left out still has its place', () => {
  const stats = statsOf(party('shop', [], ['pid']), party('garage', [], ['mdl']));
  stats.graph.edges = stats.graph.edges.filter((e) => e.family === 'pid');
  const g = ecosystemGraph(stats);
  assert.deepEqual(g.credentials.map((c) => c.id), ['pid', 'mdl']);
  assert.ok(g.credentials.every((c) => c.y > 0 && c.y < g.height));
});

test('the column heads count the parties that are left out as well, and lead to all of them', (t) => {
  // The browser's store of the chosen language.
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => 'en' } });
  t.after(() => (before ? Object.defineProperty(globalThis, 'localStorage', before) : Reflect.deleteProperty(globalThis, 'localStorage')));

  const names = new Vocabulary({ links: { requestsFeed: '', subscribe: null, privacy: null, searchCsv: '' }, families: [], fields: [], fieldNames: {}, categories: [], qualityRules: [], claimAliases: {} });
  const stats = statsOf(party('shop', [], ['pid']), party('uni', ['student-id'], ['pid']));
  const heads = (hidden: number, verifiers: number, issuers: number) => {
    const roles = [
      { role: 'verifier' as const, public: verifiers, private: 0 },
      { role: 'both' as const, public: 0, private: 1 },
      { role: 'issuer' as const, public: issuers, private: 0 },
    ];
    const chart = ecosystemChart(names, { ...stats, roles, graph: { ...stats.graph, hidden } }).toString();
    const links = [...chart.matchAll(/class="head-link" href="([^"]*)"/g)].map((m) => m[1]);
    return [[...chart.matchAll(/class="head-count">([^<]*)</g)].map((m) => m[1]), links];
  };
  const links = ['#/search?role=issuer', '#/search?role=verifier'];
  assert.deepEqual(heads(0, 1, 0), [['1', '2'], links]);
  assert.deepEqual(heads(50, 41, 10), [['11', '42'], links]);
  // Nobody is left out, but some name no credential: the search would list more than the column has.
  assert.deepEqual(heads(0, 2, 0), [['1', '2'], links.slice(0, 1)]);
});

test('an empty register gives an empty graph', () => {
  assert.deepEqual(graphOf(), { issuers: [], credentials: [], consumers: [], edges: [], height: 0 });
});

test('spread keeps the gap and stays inside the height', () => {
  assert.deepEqual(spread([50, 50, 50], 20, 100), [50, 70, 90]);
  assert.deepEqual(spread([95, 95], 20, 100), [70, 90]);
  assert.deepEqual(spread([0, 0], 20, 100), [10, 30]);
});

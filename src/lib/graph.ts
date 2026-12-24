import type { EcosystemStats } from './contract.ts';

/** One dot or box of the graph; `y` is its vertical centre. */
export interface GraphNode {
  id: string;
  y: number;
}

export interface GraphEdge {
  rpId: string;
  family: string;
  kind: 'issues' | 'asks';
}

/** Who issues and who asks for which credential, laid out in three columns. */
export interface EcosystemGraph {
  issuers: GraphNode[];
  credentials: GraphNode[];
  consumers: GraphNode[];
  edges: GraphEdge[];
  height: number;
}

const ROW = 23;
const CREDENTIAL_ROW = 58;

const mean = (values: number[]): number => values.reduce((sum, v) => sum + v, 0) / values.length;

/** Puts the nodes, in the given order, as close to their wanted position as the gap and the height allow. */
export function spread(wanted: number[], gap: number, height: number): number[] {
  const out: number[] = [];
  for (const w of wanted) out.push(Math.max(w, (out.at(-1) ?? -gap / 2) + gap));
  let limit = height - gap / 2;
  for (let i = out.length - 1; i >= 0; i--) {
    out[i] = Math.min(out[i]!, limit);
    limit = out[i]! - gap;
  }
  return out;
}

/**
 * Credentials nobody asks for come first, as no line leads on from them, then the others by demand.
 * Parties are ordered by the credentials they connect to, so that lines cross as little as possible. A party that issues and asks is in both party columns.
 */
export function ecosystemGraph({ families: all, graph }: Pick<EcosystemStats, 'families' | 'graph'>): EcosystemGraph {
  const used = all.filter((f) => f.requestedBy + f.providedBy > 0);
  const unasked = used.filter((f) => f.requestedBy === 0);
  const families = [...unasked, ...used.filter((f) => f.requestedBy > 0)];
  const rank = new Map(families.map((f, i) => [f.id, i]));
  // By credential, those who issue it first.
  const edges: GraphEdge[] = graph.edges
    .map((e) => ({ rpId: graph.parties[e.party]!.id, family: e.family, kind: e.kind }))
    .sort((x, y) => rank.get(x.family)! - rank.get(y.family)! || Number(x.kind === 'asks') - Number(y.kind === 'asks'));
  const names = new Map(graph.parties.map((p) => [p.id, p.name]));

  const column = (kind: GraphEdge['kind']) => {
    const links = new Map<string, string[]>();
    for (const e of edges) if (e.kind === kind) links.set(e.rpId, [...(links.get(e.rpId) ?? []), e.family]);
    return [...links.entries()]
      .map(([id, fams]) => ({ id, fams, order: mean(fams.map((f) => rank.get(f)!)) }))
      .sort((x, y) => x.order - y.order || names.get(x.id)!.localeCompare(names.get(y.id)!));
  };
  const issuers = column('issues');
  const consumers = column('asks');
  const height = Math.max(issuers.length * ROW, consumers.length * ROW, families.length * CREDENTIAL_ROW);

  // Consumers fill their column, credentials sit next to those who ask for them, issuers next to what they issue.
  const consumerY = spread(consumers.map((_, i) => ((i + 0.5) * height) / consumers.length), ROW, height);
  const askersY = (family: string) => {
    const ys = consumers.flatMap((c, i) => (c.fams.includes(family) ? [consumerY[i]!] : []));
    // All its askers can be among the parties that are left out; then it takes its place in the order.
    return ys.length > 0 ? mean(ys) : ((rank.get(family)! + 0.5) * height) / families.length;
  };
  const firstAsked = families[unasked.length];
  // The unasked credentials share the space above the first one with demand.
  const above = firstAsked ? askersY(firstAsked.id) - CREDENTIAL_ROW / 2 : height;
  const credentialY = spread(
    families.map((f, i) => (i < unasked.length ? ((i + 0.5) * above) / unasked.length : askersY(f.id))),
    CREDENTIAL_ROW,
    height,
  );
  const issuerY = spread(issuers.map((p) => mean(p.fams.map((f) => credentialY[rank.get(f)!]!))), ROW, height);

  return {
    issuers: issuers.map((p, i) => ({ id: p.id, y: issuerY[i]! })),
    credentials: families.map((f, i) => ({ id: f.id, y: credentialY[i]! })),
    consumers: consumers.map((p, i) => ({ id: p.id, y: consumerY[i]! })),
    edges,
    height,
  };
}

import type { EcosystemStats, Role } from '../lib/contract.ts';
import { type GraphEdge, type GraphNode, ecosystemGraph } from '../lib/graph.ts';
import type { Vocabulary } from '../lib/vocabulary.ts';
import { type Html, L, fmt, html, plural, route, truncate } from './dom.ts';
import { familyHref, rpHref } from './parts.ts';

const W = 1120;
const TOP = 34;
const ISSUER_X = 338;
const CONSUMER_X = W - 338;
const BOX = { w: 216, h: 42 };
const BOX_L = (W - BOX.w) / 2;
const BOX_R = BOX_L + BOX.w;

/** Issuers on the left, credentials in the middle, the parties asking for them on the right. */
export function ecosystemChart(v: Vocabulary, stats: Pick<EcosystemStats, 'families' | 'graph' | 'roles'>): Html {
  const g = ecosystemGraph(stats);
  if (g.edges.length === 0) return html`<p class="empty">${L('Nothing to show.', 'Keine Daten.')}</p>`;
  const yOf = (nodes: GraphNode[]) => new Map(nodes.map((n) => [n.id, n.y + TOP]));
  const ys = { issues: yOf(g.issuers), asks: yOf(g.consumers), credential: yOf(g.credentials) };
  const names = (rpId: string, kind: GraphEdge['kind']) =>
    g.edges.filter((e) => e.rpId === rpId && e.kind === kind).map((e) => v.familyLabel(e.family)).join(', ');

  const partyNames = new Map(stats.graph.parties.map((p) => [p.id, p.name]));
  const families = new Map(stats.families.map((f) => [f.id, f]));

  const line = (e: GraphEdge) => {
    const issues = e.kind === 'issues';
    const [x1, x2] = issues ? [ISSUER_X + 6, BOX_L] : [BOX_R, CONSUMER_X - 6];
    const party = ys[e.kind].get(e.rpId)!;
    const credential = ys.credential.get(e.family)!;
    const [y1, y2] = issues ? [party, credential] : [credential, party];
    const mid = (x1 + x2) / 2;
    return html`<path class="graph-edge ${e.kind}" data-party="${e.rpId}" data-family="${e.family}" d="M${x1},${y1.toFixed(1)} C${mid},${y1.toFixed(1)} ${mid},${y2.toFixed(1)} ${x2},${y2.toFixed(1)}"/>`;
  };

  const party = (kind: GraphEdge['kind']) => (n: GraphNode) => {
    const name = partyNames.get(n.id)!;
    const issued = names(n.id, 'issues');
    const asked = names(n.id, 'asks');
    const tip = [name, issued && `${L('issues', 'stellt aus')}: ${issued}`, asked && `${L('asks for', 'fragt an')}: ${asked}`].filter(Boolean).join(' · ');
    const y = n.y + TOP;
    const left = kind === 'issues';
    const x = left ? ISSUER_X : CONSUMER_X;
    return html`<a class="graph-node ${kind}" href="${rpHref(n.id)}" data-party="${n.id}" data-tip="${tip}" aria-label="${tip}">
      <rect class="hit" x="${left ? 0 : x - 10}" y="${y - 11}" width="${ISSUER_X + 10}" height="22"/>
      <circle cx="${x}" cy="${y}" r="4.5"/>
      <text x="${left ? x - 12 : x + 12}" y="${y + 4}" text-anchor="${left ? 'end' : 'start'}">${truncate(name, 46)}</text>
    </a>`;
  };

  // The box is a group, not a link: its name opens the credential page and each count opens the search behind it, and links must not nest.
  const credential = (n: GraphNode) => {
    const { requestedBy, providedBy } = families.get(n.id)!;
    const label = v.familyLabel(n.id);
    const count = (size: number, text: string, tip: string, params: Record<string, string>) =>
      size > 0 ? html`<a href="${route('search', params)}" data-tip="${tip}" aria-label="${tip}">${text}</a>` : html`<tspan>${text}</tspan>`;
    const issued = count(
      providedBy,
      L(plural(providedBy, 'issuer', 'issuers'), `${fmt(providedBy)} Aussteller`),
      L(`${label}: issued by ${plural(providedBy, 'party', 'parties')}`, `${label}: ausgestellt von ${plural(providedBy, 'Beteiligtem', 'Beteiligten')}`),
      { issues: n.id },
    );
    const asking = count(
      requestedBy,
      L(`${fmt(requestedBy)} asking`, plural(requestedBy, 'Anfragender', 'Anfragende')),
      L(`${label}: asked for by ${plural(requestedBy, 'party', 'parties')}`, `${label}: angefragt von ${plural(requestedBy, 'Beteiligtem', 'Beteiligten')}`),
      { asks: n.id },
    );
    const y = n.y + TOP;
    return html`<g class="graph-node credential" data-family="${n.id}">
      <rect class="box" x="${BOX_L}" y="${y - BOX.h / 2}" width="${BOX.w}" height="${BOX.h}" rx="4"/>
      <a class="name-link" href="${familyHref(n.id)}" data-tip="${label}"><text class="name" x="${W / 2}" y="${y - 3}" text-anchor="middle">${truncate(label, 31)}</text></a>
      <text class="counts" x="${W / 2}" y="${y + 13}" text-anchor="middle">${issued} · ${asking}</text>
    </g>`;
  };

  // A column head links to the search only where that search lists exactly the parties of the column.
  const head = (x: number, anchor: string, text: string, n?: number, params?: Record<string, string>, matches?: number) => {
    const label = html`<text class="graph-head" x="${x}" y="14" text-anchor="${anchor}">${text}${n === undefined ? '' : html` <tspan class="head-count">${fmt(n)}</tspan>`}</text>`;
    return params && n === matches ? html`<a class="head-link" href="${route('search', params)}">${label}</a>` : label;
  };
  const withRole = (role: Role) => stats.roles.filter((r) => r.role === role || r.role === 'both').reduce((sum, r) => sum + r.public + r.private, 0);
  const { hidden } = stats.graph;
  // Where parties are left out, the head says how many there are and not how many are drawn.
  const total = (drawn: GraphNode[], role: Role) => (hidden > 0 ? withRole(role) : drawn.length);
  return html`<ul class="legend" aria-hidden="true"><li style="--c:var(--tone-issue)">${L('Issues', 'Stellt aus')}</li><li style="--c:var(--accent)">${L('Asks for', 'Fragt an')}</li></ul>
  <div class="graph-wrap"><svg class="graph" viewBox="0 0 ${W} ${Math.ceil(g.height + TOP)}" role="group" aria-label="${L('Issuers, credentials and the parties asking for them', 'Aussteller, Nachweise und die Beteiligten, die sie anfragen')}">
    ${head(ISSUER_X + 5, 'end', L('Issuers', 'Aussteller'), total(g.issuers, 'issuer'), { role: 'issuer' }, withRole('issuer'))}${head(W / 2, 'middle', L('Credentials', 'Nachweise'))}${head(CONSUMER_X - 5, 'start', L('Asking parties', 'Anfragende Beteiligte'), total(g.consumers, 'verifier'), { role: 'verifier' }, withRole('verifier'))}
    <g aria-hidden="true">${g.edges.map(line)}</g>
    ${g.issuers.map(party('issues'))}${g.credentials.map(credential)}${g.consumers.map(party('asks'))}
  </svg></div>${
    hidden > 0
      ? html`<p class="small muted after-chart">${L(
          `${plural(hidden, 'more party is', 'more parties are')} left out so that the chart stays readable.`,
          `${plural(hidden, 'weiterer Beteiligter fehlt', 'weitere Beteiligte fehlen')} hier, damit die Grafik lesbar bleibt.`,
        )}</p>`
      : ''
  }`;
}

/** Hovering or focusing a party or credential keeps its connections and fades the rest. */
export function installGraphHighlight(): void {
  let current: Element | null = null;
  const show = (target: EventTarget | null) => {
    const node = target instanceof Element ? target.closest<SVGElement>('.graph-node') : null;
    if (node === current) return;
    const clear = current?.closest('.graph');
    clear?.classList.remove('tracing');
    for (const el of clear?.querySelectorAll('.on') ?? []) el.classList.remove('on');
    current = node;
    const svg = node?.closest('.graph');
    if (!node || !svg) return;
    const { party, family } = node.dataset;
    const parties = new Set([party]);
    const families = new Set([family]);
    for (const edge of svg.querySelectorAll<SVGElement>('.graph-edge')) {
      if (edge.dataset.party !== party && edge.dataset.family !== family) continue;
      edge.classList.add('on');
      if (party) families.add(edge.dataset.family);
      else parties.add(edge.dataset.party);
    }
    for (const n of svg.querySelectorAll<SVGElement>('.graph-node')) {
      const { party: p, family: f } = n.dataset;
      n.classList.toggle('on', p ? parties.has(p) : families.has(f));
    }
    svg.classList.add('tracing');
  };
  document.addEventListener('mouseover', (e) => show(e.target));
  document.addEventListener('focusin', (e) => show(e.target));
  document.addEventListener('focusout', () => show(null));
}

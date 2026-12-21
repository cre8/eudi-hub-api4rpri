/**
 * Small chart set drawn as HTML and SVG, following the dataviz method: one series in
 * slot 1, sequential blue for magnitude, thin marks with 4px rounded data-ends,
 * hairline grid, a tooltip on every mark and a table view behind every chart.
 */
import { type Html, L, fmt, html, pct, raw } from './dom.ts';

export interface Bar {
  label: string;
  value: number;
  href?: string;
  tip?: string;
  /** Printed after the value, e.g. "of 34". Stays out of the bar end label. */
  note?: string;
}

export interface TableView {
  head: string[];
  rows: (string | number | Html)[][];
}

export function figure(title: string, subtitle: string | null, chart: Html, table?: TableView): Html {
  return html`<figure class="card chart">
    <figcaption><h3>${title}</h3>${subtitle ? html`<p class="sub">${subtitle}</p>` : ''}</figcaption>
    ${chart}
    ${table ? html`<details class="table-view"><summary>${L('Show as table', 'Als Tabelle anzeigen')}</summary>${dataTable(table)}</details>` : ''}
  </figure>`;
}

export function dataTable(t: TableView): Html {
  return html`<div class="table-wrap"><table>
    <thead><tr>${t.head.map((h) => html`<th scope="col">${h}</th>`)}</tr></thead>
    <tbody>${t.rows.map((r) => html`<tr>${r.map((c, i) => (i === 0 ? html`<th scope="row">${c}</th>` : html`<td class="${typeof c === 'number' ? 'num' : ''}">${c}</td>`))}</tr>`)}</tbody>
  </table></div>`;
}

/** Horizontal bars, ranked by the caller. One series, so no legend. */
export function hbar(bars: Bar[], opts: { max?: number; format?: (n: number) => string } = {}): Html {
  if (bars.length === 0) return html`<p class="empty">${L('Nothing to show.', 'Keine Daten.')}</p>`;
  const max = opts.max ?? Math.max(...bars.map((b) => b.value), 1);
  const f = opts.format ?? fmt;
  return html`<ul class="hbar">${bars.map((b) => {
    const width = max > 0 ? (b.value / max) * 100 : 0;
    const tip = b.tip ?? `${b.label}: ${f(b.value)}${b.note ? ` ${b.note}` : ''}`;
    const inner = html`<span class="hbar-label" title="${b.label}">${b.label}</span>
      <span class="hbar-track"><span class="hbar-bar" style="--w:${width.toFixed(2)}%"></span><span class="hbar-value">${f(b.value)}</span></span>`;
    return b.href
      ? html`<li><a class="hbar-row" href="${b.href}" data-tip="${tip}" aria-label="${tip}">${inner}</a></li>`
      : html`<li class="hbar-row" tabindex="0" data-tip="${tip}" aria-label="${tip}">${inner}</li>`;
  })}</ul>`;
}

function niceMax(v: number): number {
  if (v <= 5) return Math.max(v, 1);
  const pow = 10 ** Math.floor(Math.log10(v));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * pow * 4 >= v)! * pow;
  return Math.ceil(v / step) * step;
}

/** Vertical columns along an ordered axis (time or a count). */
export function columns(bars: Bar[], opts: { height?: number; every?: number } = {}): Html {
  if (bars.length === 0) return html`<p class="empty">${L('Nothing to show.', 'Keine Daten.')}</p>`;
  const W = 720;
  const H = opts.height ?? 220;
  const pad = { l: 36, r: 8, t: 12, b: 28 };
  const max = niceMax(Math.max(...bars.map((b) => b.value)));
  const ticks = max <= 5 ? max : 4;
  const band = (W - pad.l - pad.r) / bars.length;
  const bw = Math.min(24, band - 2);
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const every = opts.every ?? Math.max(1, Math.ceil(bars.length / 12));
  let svg = '';
  for (let i = 0; i <= ticks; i++) {
    const v = (max / ticks) * i;
    svg += `<line class="grid${i === 0 ? ' base' : ''}" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/>`;
    svg += `<text class="tick" x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end">${fmt(Math.round(v))}</text>`;
  }
  bars.forEach((b, i) => {
    const x = pad.l + band * i + (band - bw) / 2;
    const top = y(b.value);
    const h = y(0) - top;
    const r = Math.min(4, h, bw / 2);
    const tip = b.tip ?? `${b.label}: ${fmt(b.value)}`;
    const attrs = `class="col-hit" data-tip="${escAttr(tip)}" tabindex="0" role="img" aria-label="${escAttr(tip)}"`;
    svg += `<g ${attrs}><rect class="hit" x="${pad.l + band * i}" y="${pad.t}" width="${band}" height="${H - pad.t - pad.b}"/>`;
    if (h > 0) {
      svg += `<path class="col" d="M${x},${y(0)} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${y(0)} Z"/>`;
    }
    svg += '</g>';
    if (i % every === 0) {
      svg += `<text class="tick" x="${x + bw / 2}" y="${H - 8}" text-anchor="middle">${escAttr(b.label)}</text>`;
    }
  });
  return html`<div class="columns-wrap"><svg class="columns" viewBox="0 0 ${W} ${H}" role="group">${raw(svg)}</svg></div>`;
}

function escAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const RAMP = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];

/** Sequential cell colour for a share between 0 and 1; 0 stays empty. */
export function rampColor(share: number): string | null {
  if (share <= 0) return null;
  return RAMP[Math.min(RAMP.length - 1, Math.floor(share * RAMP.length))]!;
}

export interface Matrix {
  rows: { label: string; href?: string }[];
  cols: { label: string; href?: string }[];
  /** Share in [0, 1] that drives the colour. */
  share: (r: number, c: number) => number;
  tip: (r: number, c: number) => string;
}

/** A heatmap as a table, so it stays readable to screen readers. Cell colour = share. */
export function heatmap(m: Matrix, opts: { legend: string; diagonal?: boolean } = { legend: '' }): Html {
  return html`<div class="heatmap-wrap"><table class="heatmap">
    <thead><tr><td></td>${m.cols.map((c) => html`<th scope="col"><span>${c.href ? html`<a href="${c.href}">${c.label}</a>` : c.label}</span></th>`)}</tr></thead>
    <tbody>${m.rows.map((r, ri) => html`<tr><th scope="row">${r.href ? html`<a href="${r.href}">${r.label}</a>` : r.label}</th>${m.cols.map((_, ci) => {
      if (opts.diagonal === false && ri === ci) return html`<td class="cell diag" aria-hidden="true"></td>`;
      const share = m.share(ri, ci);
      const color = rampColor(share);
      const tip = m.tip(ri, ci);
      return html`<td class="cell" tabindex="${color ? 0 : -1}" data-tip="${tip}" aria-label="${tip}"${raw(color ? ` style="--c:${color}"` : '')}></td>`;
    })}</tr>`)}</tbody>
  </table></div>
  ${opts.legend ? html`<div class="ramp-legend" aria-hidden="true"><span>${opts.legend}</span><span>${pct(0)}</span>${RAMP.map((c) => html`<i style="background:${c}"></i>`)}<span>${pct(1)}</span></div>` : ''}`;
}

export function statTiles(tiles: { label: string; value: number | string; note?: string; href?: string }[]): Html {
  return html`<div class="tiles">${tiles.map((t) => {
    const body = html`<span class="tile-label">${t.label}</span><span class="tile-value">${typeof t.value === 'number' ? fmt(t.value) : t.value}</span>${t.note ? html`<span class="tile-note">${t.note}</span>` : ''}`;
    return t.href ? html`<a class="tile" href="${t.href}">${body}</a>` : html`<div class="tile">${body}</div>`;
  })}</div>`;
}

/** One tooltip for the whole page, fed by data-tip on hover and keyboard focus. */
export function installTooltip(): void {
  const tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  const show = (target: Element | null, x?: number, y?: number) => {
    const el = target?.closest<HTMLElement | SVGElement>('[data-tip]');
    if (!el) {
      tip.hidden = true;
      return;
    }
    tip.textContent = el.dataset.tip ?? '';
    tip.hidden = false;
    const rect = el.getBoundingClientRect();
    const px = x ?? rect.left + rect.width / 2;
    const py = y ?? rect.top;
    const w = tip.offsetWidth;
    tip.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, px - w / 2))}px`;
    tip.style.top = `${Math.max(8, py - tip.offsetHeight - 12)}px`;
  };
  document.addEventListener('mousemove', (e) => show(e.target as Element, e.clientX, e.clientY));
  document.addEventListener('focusin', (e) => show(e.target as Element));
  document.addEventListener('focusout', () => (tip.hidden = true));
  document.addEventListener('scroll', () => (tip.hidden = true), { passive: true });
}

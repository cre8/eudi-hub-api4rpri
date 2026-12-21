/**
 * Small chart set drawn as HTML and SVG: one series, neutral marks with a single highlight
 * in the EUDI Hub's petrol or mint, a sequential petrol ramp for magnitude, hairline grid,
 * a tooltip on every mark and a table view behind every chart.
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

/** Ranked rows: label and value on a line, a thin bar below. The largest value is highlighted. */
export function hbar(bars: Bar[], opts: { max?: number; format?: (n: number) => string } = {}): Html {
  if (bars.length === 0) return html`<p class="empty">${L('Nothing to show.', 'Keine Daten.')}</p>`;
  const max = opts.max ?? Math.max(...bars.map((b) => b.value), 1);
  const f = opts.format ?? fmt;
  const top = Math.max(...bars.map((b) => b.value));
  return html`<ul class="hbar">${bars.map((b) => {
    const width = max > 0 ? (b.value / max) * 100 : 0;
    const tip = b.tip ?? `${b.label}: ${f(b.value)}${b.note ? ` ${b.note}` : ''}`;
    const lead = top > 0 && b.value === top ? ' hbar-lead' : '';
    const inner = html`<span class="hbar-top"><span class="hbar-label" title="${b.label}">${b.label}</span><span class="hbar-value">${f(b.value)}</span></span>
      <span class="hbar-track"><span class="hbar-bar" style="--w:${width.toFixed(2)}%"></span></span>`;
    return b.href
      ? html`<li><a class="hbar-row${lead}" href="${b.href}" data-tip="${tip}" aria-label="${tip}">${inner}</a></li>`
      : html`<li><div class="hbar-row${lead}" tabindex="0" data-tip="${tip}" aria-label="${tip}">${inner}</div></li>`;
  })}</ul>`;
}

function niceMax(v: number): number {
  if (v <= 5) return Math.max(v, 1);
  const pow = 10 ** Math.floor(Math.log10(v));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * pow * 4 >= v)! * pow;
  return Math.ceil(v / step) * step;
}

/** Vertical columns along an ordered axis (time or a count). `highlight` marks one column and prints its value. */
export function columns(bars: Bar[], opts: { height?: number; every?: number; highlight?: number } = {}): Html {
  if (bars.length === 0) return html`<p class="empty">${L('Nothing to show.', 'Keine Daten.')}</p>`;
  const W = 1120;
  const H = opts.height ?? 220;
  const pad = { l: 36, r: 8, t: 20, b: 28 };
  const max = niceMax(Math.max(...bars.map((b) => b.value)));
  const ticks = max <= 5 ? max : 4;
  const band = (W - pad.l - pad.r) / bars.length;
  const bw = Math.min(56, Math.max(2, band * 0.72));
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
    const hi = i === opts.highlight;
    if (h > 0) {
      svg += `<path class="col${hi ? ' hi' : ''}" d="M${x},${y(0)} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${y(0)} Z"/>`;
    }
    svg += '</g>';
    if (hi) svg += `<text class="hi-label" x="${x + bw / 2}" y="${top - 6}" text-anchor="middle" aria-hidden="true">${fmt(b.value)}</text>`;
    if (i % every === 0) {
      svg += `<text class="tick" x="${x + bw / 2}" y="${H - 8}" text-anchor="middle">${escAttr(b.label)}</text>`;
    }
  });
  return html`<div class="columns-wrap"><svg class="columns" viewBox="0 0 ${W} ${H}" role="group">${raw(svg)}</svg></div>`;
}

function escAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** EUDI Hub petrol, light to dark. */
const RAMP = ['#c3f2ff', '#70e1ff', '#06bee1', '#0495b1', '#02768d', '#015465', '#00303b'];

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

export interface SplitPart {
  label: string;
  value: number;
  /** A CSS colour, normally one of the --tone-* variables. */
  color: string;
}

export interface Tile {
  label: string;
  value: number | string;
  note?: string;
  href?: string;
  /** A short change next to the value, e.g. "+22 in 7 days". */
  delta?: string;
  /** Parts of the value, drawn as one proportional bar with a legend. Makes the tile wide. */
  split?: SplitPart[];
}

/** Key figures in one ruled strip. */
export function statTiles(tiles: Tile[]): Html {
  return html`<div class="tiles">${tiles.map((t) => {
    const body = html`<span class="tile-label">${t.label}</span>
      <span class="tile-value">${typeof t.value === 'number' ? fmt(t.value) : t.value}${t.delta ? html`<span class="tile-delta">${t.delta}</span>` : ''}</span>
      ${t.split ? splitBar(t.split) : ''}
      ${t.note ? html`<span class="tile-note">${t.note}</span>` : ''}`;
    const cls = `tile${t.split ? ' tile-wide' : ''}`;
    return t.href ? html`<a class="${cls}" href="${t.href}">${body}</a>` : html`<div class="${cls}">${body}</div>`;
  })}</div>`;
}

function splitBar(parts: SplitPart[]): Html {
  const shown = parts.filter((p) => p.value > 0);
  return html`<span class="split" aria-hidden="true">${shown.map((p) => html`<i style="--n:${p.value};--c:${p.color}"></i>`)}</span>
    <ul class="legend">${parts.map((p) => html`<li style="--c:${p.color}">${p.label}<b>${fmt(p.value)}</b></li>`)}</ul>`;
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

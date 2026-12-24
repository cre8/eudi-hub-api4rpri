import type { Text } from '../lib/contract.ts';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

/** Tagged template that escapes every interpolated value unless it is marked as HTML. */
export class Html {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString(): string {
    return this.value;
  }
}

export function raw(value: string): Html {
  return new Html(value);
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  let out = strings[0] ?? '';
  values.forEach((v, i) => {
    out += render(v) + (strings[i + 1] ?? '');
  });
  return new Html(out);
}

function render(v: unknown): string {
  if (v instanceof Html) return v.value;
  if (Array.isArray(v)) return v.map(render).join('');
  if (v === null || v === undefined || v === false) return '';
  if (typeof v === 'boolean') return String(v);
  return esc(v);
}

/** Markup as nodes, to be put into the page. */
export function fragment(markup: string): DocumentFragment {
  const template = document.createElement('template');
  template.innerHTML = markup;
  return template.content;
}

export type Lang = 'en' | 'de';

/** The stored choice, else the browser's language. */
export function preferredLang(): Lang {
  const stored = localStorage.getItem('lang');
  if (stored === 'de' || stored === 'en') return stored;
  return navigator.language.toLowerCase().startsWith('de') ? 'de' : 'en';
}

export function setPreferredLang(lang: Lang): void {
  localStorage.setItem('lang', lang);
  document.documentElement.lang = lang;
}

/** The interface text in the current language. */
export function L(en: string, de: string): string {
  return preferredLang() === 'de' ? de : en;
}

/** Interface markup in the current language. */
export function LH(en: Html, de: Html): Html {
  return preferredLang() === 'de' ? de : en;
}

export function locale(): string {
  return preferredLang() === 'de' ? 'de-DE' : 'en-GB';
}

/** Text from the register in the current language, else the other one. */
export function pick(text: Text): string {
  const lang = preferredLang();
  return text[lang] ?? text[lang === 'en' ? 'de' : 'en'] ?? '';
}

export const fmt = (n: number): string => new Intl.NumberFormat(locale()).format(n);
export const pct = (n: number): string =>
  new Intl.NumberFormat(locale(), { style: 'percent', maximumFractionDigits: 0 }).format(n);

export function date(iso: string | null | undefined): string {
  if (!iso) return '–';
  return new Date(iso).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** Date and time of a register sync, in German time: the register syncs at midnight there, which is the day before in UTC. */
export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '–';
  return new Date(iso).toLocaleString(locale(), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Europe/Berlin',
    timeZoneName: 'short',
  });
}

/** "3 hours ago" / "vor 3 Stunden" */
export function ago(seconds: number): string {
  const [n, unit] =
    seconds < 90 ? [1, 'minute' as const] : seconds < 5400 ? [seconds / 60, 'minute' as const] : seconds < 129_600 ? [seconds / 3600, 'hour' as const] : [seconds / 86_400, 'day' as const];
  return new Intl.RelativeTimeFormat(locale()).format(-Math.round(n), unit);
}

export function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(locale(), { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** "3 events" / "3 Ereignisse": pass the singular and plural of the current language. */
export function plural(n: number, one: string, many: string): string {
  return `${fmt(n)} ${n === 1 ? one : many}`;
}

/** A link to a register-supplied URL. Only http(s) URLs reach this point. */
export function extLink(url: string, label = url): Html {
  return html`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
}

export function route(path: string, params?: Record<string, string | undefined>): string {
  const query = new URLSearchParams(
    Object.entries(params ?? {}).filter((e): e is [string, string] => Boolean(e[1])),
  ).toString();
  return `#/${path}${query ? `?${query}` : ''}`;
}

export function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

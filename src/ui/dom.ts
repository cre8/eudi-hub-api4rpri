import type { Text } from '../lib/types.ts';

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
  return esc(v);
}

export type Lang = 'en' | 'de';

export function preferredLang(): Lang {
  return localStorage.getItem('lang') === 'de' ? 'de' : 'en';
}

export function setPreferredLang(lang: Lang): void {
  localStorage.setItem('lang', lang);
}

export function pick(text: Text): string {
  const lang = preferredLang();
  return text[lang] ?? text[lang === 'en' ? 'de' : 'en'] ?? '';
}

const numberFormat = new Intl.NumberFormat('en');
export const fmt = (n: number): string => numberFormat.format(n);
export const pct = (n: number): string => `${Math.round(n * 100)}%`;

export function date(iso: string | null | undefined): string {
  if (!iso) return '–';
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function plural(n: number, one: string, many = `${one}s`): string {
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

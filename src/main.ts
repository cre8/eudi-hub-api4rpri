import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './style.css';
import { Analytics } from './lib/analytics.ts';
import type { Register } from './lib/types.ts';
import { changesPage } from './pages/changes.ts';
import { credentialPage, credentialsPage } from './pages/credentials.ts';
import { ecosystemPage } from './pages/ecosystem.ts';
import { fieldPage, fieldsPage } from './pages/fields.ts';
import { linksPage } from './pages/links.ts';
import { overviewPage } from './pages/overview.ts';
import { qualityPage } from './pages/quality.ts';
import { rpPage } from './pages/rp.ts';
import { bindSearch, searchPage } from './pages/search.ts';
import { installTooltip } from './ui/charts.ts';
import { installGraphHighlight } from './ui/graph.ts';
import { type Html, L, LH, date, dateTime, html, preferredLang, route, setPreferredLang } from './ui/dom.ts';

const API = 'https://api.eudi-hub.gov.de/transparency/v1/wallet-relying-parties';
const DOCS = 'https://eudi-hub.gov.de/api/docs';

const nav = () =>
  [
    ['', L('Overview', 'Übersicht')],
    ['search', L('Search', 'Suche')],
    ['credentials', L('Credentials', 'Nachweise')],
    ['fields', L('Fields', 'Felder')],
    ['links', L('Links', 'Zusammenhänge')],
    ['ecosystem', L('Ecosystem', 'Ökosystem')],
    ['changes', L('Changes', 'Änderungen')],
    ['quality', L('Data quality', 'Datenqualität')],
  ] as const;

const main = document.querySelector<HTMLElement>('#main')!;
const navEl = document.querySelector<HTMLElement>('#nav')!;
const footer = document.querySelector<HTMLElement>('#footer')!;

function parseHash(): { path: string[]; params: Record<string, string> } {
  const [p = '', q = ''] = location.hash.replace(/^#\/?/, '').split('?');
  return {
    path: p.split('/').filter(Boolean).map(decodeURIComponent),
    params: Object.fromEntries(new URLSearchParams(q)),
  };
}

function page(a: Analytics): { html: Html; section: string; title: string } {
  const { path, params } = parseHash();
  const [section = '', id = ''] = path;
  switch (section) {
    case '':
      return { html: overviewPage(a), section, title: L('Overview', 'Übersicht') };
    case 'search':
      return { html: searchPage(a, params), section, title: L('Search', 'Suche') };
    case 'rp':
      return { html: rpPage(a, id, params.field), section: 'search', title: a.rp(id)?.name ?? L('Not found', 'Nicht gefunden') };
    case 'credentials':
      return { html: credentialsPage(a), section, title: L('Credentials', 'Nachweise') };
    case 'credential':
      return { html: credentialPage(a, id), section: 'credentials', title: a.familyLabel(id) };
    case 'fields':
      return { html: fieldsPage(a, params.family), section, title: L('Fields', 'Felder') };
    case 'field':
      return { html: fieldPage(a, id), section: 'fields', title: a.claimLabel(id) };
    case 'links':
      return { html: linksPage(a, params.family), section, title: L('Links', 'Zusammenhänge') };
    case 'ecosystem':
      return { html: ecosystemPage(a), section, title: L('Ecosystem', 'Ökosystem') };
    case 'changes':
      return { html: changesPage(a, params), section, title: L('Changes', 'Änderungen') };
    case 'quality':
      return { html: qualityPage(a), section, title: L('Data quality', 'Datenqualität') };
    default:
      return {
        html: html`<h1 tabindex="-1">${L('Not found', 'Nicht gefunden')}</h1><p><a href="#/">${L('Back to the overview', 'Zurück zur Übersicht')}</a></p>`,
        section: '',
        title: L('Not found', 'Nicht gefunden'),
      };
  }
}

let lastPath = '';

/** Interface parts outside <main>: navigation, language switch, footer, skip link. */
function renderChrome(a: Analytics, section: string): void {
  const lang = preferredLang();
  document.documentElement.lang = lang;
  navEl.setAttribute('aria-label', L('Sections', 'Bereiche'));
  navEl.innerHTML = html`<ul>${nav().map(
    ([href, label]) => html`<li><a href="#/${href}"${href === section ? html` aria-current="page"` : ''}>${label}</a></li>`,
  )}</ul>`.toString();
  // On phones the navigation scrolls sideways: keep the current section in view.
  const current = navEl.querySelector<HTMLElement>('[aria-current]');
  if (current) navEl.scrollLeft = Math.max(0, current.offsetLeft - navEl.clientWidth / 2 + current.offsetWidth / 2);

  const toggle = document.querySelector<HTMLElement>('#lang')!;
  toggle.setAttribute('aria-label', L('Language', 'Sprache'));
  toggle.innerHTML = html`${(['en', 'de'] as const).map(
    (l) => html`<button type="button" data-lang="${l}" lang="${l}" aria-pressed="${String(l === lang)}" aria-label="${l === 'en' ? 'English' : 'Deutsch'}">${l.toUpperCase()}</button>`,
  )}`.toString();

  document.querySelector('.skip-link')!.textContent = L('Skip to content', 'Zum Inhalt springen');
  document.querySelector('.unofficial')!.textContent = L('unofficial', 'inoffiziell');
  document.querySelector('#sync')!.textContent = L(`Synced ${dateTime(a.register.syncedAt)}`, `Stand ${dateTime(a.register.syncedAt)}`);

  const api = html`<a href="${API}" target="_blank" rel="noopener noreferrer">${L('EUDI Hub transparency API', 'Transparenz-API des EUDI Hub')}</a>`;
  const docs = html`<a href="${DOCS}" target="_blank" rel="noopener noreferrer">${L('API documentation', 'API-Dokumentation')}</a>`;
  footer.innerHTML = LH(
    html`Register state ${dateTime(a.register.syncedAt)} · crawled nightly since ${date(a.register.snapshots[0])} · source: ${api} (live register, not the sandbox; ${docs}). Not an official EUDI Hub service.`,
    html`Registerstand ${dateTime(a.register.syncedAt)} · nächtlich abgerufen seit ${date(a.register.snapshots[0])} · Quelle: ${api} (Live-Register, nicht die Sandbox; ${docs}). Kein offizieller Dienst des EUDI Hub.`,
  ).toString();
}

function render(a: Analytics): void {
  const active = document.activeElement as HTMLInputElement | null;
  const focusName = active?.closest('#search-form') ? active.name : null;
  const caret = focusName === 'q' ? active!.selectionStart : null;

  // Every change of a filter renders the page anew; the toggle stays as the visitor left it.
  const moreFilters = () => main.querySelector<HTMLDetailsElement>('.more-filters');
  const moreOpen = moreFilters()?.open;

  a.lang = preferredLang();
  const { html: content, section, title } = page(a);
  main.innerHTML = content.toString();
  const more = moreFilters();
  if (more && moreOpen !== undefined) more.open = moreOpen;
  document.title = `${title} · EUDI Hub Monitor`;
  renderChrome(a, section);

  bindSearch();
  for (const form of main.querySelectorAll<HTMLFormElement>('form[data-nav]')) {
    form.addEventListener('change', () => {
      const q = new URLSearchParams([...new FormData(form).entries()].map(([k, v]) => [k, String(v)]).filter(([, v]) => v));
      location.hash = `#/${form.dataset.nav}${q.size ? `?${q}` : ''}`;
    });
  }

  const path = location.hash.split('?')[0] ?? '';
  if (focusName) {
    const el = main.querySelector<HTMLInputElement>(`#search-form [name="${focusName}"]`);
    el?.focus();
    if (el && caret !== null) el.setSelectionRange(caret, caret);
  } else if (path !== lastPath) {
    window.scrollTo(0, 0);
    main.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
  }
  lastPath = path;
}

async function start(): Promise<void> {
  document.documentElement.lang = preferredLang();
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}data/register.json`);
    if (!res.ok) throw new Error(`register.json answered ${res.status}`);
    const a = new Analytics((await res.json()) as Register);
    installTooltip();
    installGraphHighlight();
    document.querySelector('.skip-link')?.addEventListener('click', (e) => {
      e.preventDefault();
      main.focus();
    });
    document.querySelector<HTMLElement>('#lang')!.addEventListener('click', (e) => {
      const l = (e.target as HTMLElement).closest<HTMLElement>('[data-lang]')?.dataset.lang;
      if ((l === 'en' || l === 'de') && l !== preferredLang()) {
        setPreferredLang(l);
        render(a);
        document.querySelector<HTMLElement>(`#lang [data-lang="${l}"]`)?.focus();
      }
    });
    main.addEventListener('click', (e) => {
      const anchor = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-anchor]');
      if (anchor) {
        e.preventDefault();
        document.querySelector(anchor.getAttribute('href')!)?.scrollIntoView({ behavior: 'smooth' });
      }
    });
    main.addEventListener('submit', (e) => {
      const form = (e.target as HTMLElement).closest<HTMLFormElement>('form[data-go]');
      if (!form) return;
      e.preventDefault();
      const q = String(new FormData(form).get('q') ?? '').trim();
      location.hash = route('search', { q });
    });
    // "/" jumps to the search field, as on most search-heavy sites.
    document.addEventListener('keydown', (e) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable]')) return;
      e.preventDefault();
      const field = main.querySelector<HTMLInputElement>('input[type="search"]');
      if (field) field.focus();
      else location.hash = route('search');
    });
    window.addEventListener('hashchange', () => render(a));
    render(a);
  } catch (err) {
    main.innerHTML = html`<h1>${L('Could not load the register', 'Das Register konnte nicht geladen werden')}</h1><p>${String(err)}</p>`.toString();
  }
}

void start();

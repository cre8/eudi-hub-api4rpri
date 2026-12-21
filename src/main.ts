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
import { type Html, date, html, preferredLang, setPreferredLang } from './ui/dom.ts';

const NAV: [string, string][] = [
  ['', 'Overview'],
  ['search', 'Search'],
  ['credentials', 'Credentials'],
  ['fields', 'Fields'],
  ['links', 'Links'],
  ['ecosystem', 'Ecosystem'],
  ['changes', 'Changes'],
  ['quality', 'Data quality'],
];

const main = document.querySelector<HTMLElement>('#main')!;
const nav = document.querySelector<HTMLElement>('#nav')!;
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
      return { html: overviewPage(a), section, title: 'Overview' };
    case 'search':
      return { html: searchPage(a, params), section, title: 'Search' };
    case 'rp':
      return { html: rpPage(a, id), section: 'search', title: a.rp(id)?.name ?? 'Not found' };
    case 'credentials':
      return { html: credentialsPage(a), section, title: 'Credentials' };
    case 'credential':
      return { html: credentialPage(a, id), section: 'credentials', title: a.familyLabel(id) };
    case 'fields':
      return { html: fieldsPage(a, params.family), section, title: 'Fields' };
    case 'field':
      return { html: fieldPage(a, id), section: 'fields', title: a.claimLabel(id) };
    case 'links':
      return { html: linksPage(a, params.family), section, title: 'Links' };
    case 'ecosystem':
      return { html: ecosystemPage(a), section, title: 'Ecosystem' };
    case 'changes':
      return { html: changesPage(a, params.kind), section, title: 'Changes' };
    case 'quality':
      return { html: qualityPage(a), section, title: 'Data quality' };
    default:
      return { html: html`<h1>Not found</h1><p><a href="#/">Back to the overview</a></p>`, section: '', title: 'Not found' };
  }
}

let lastPath = '';

function render(a: Analytics): void {
  const active = document.activeElement as HTMLInputElement | null;
  const focusName = active?.closest('#search-form') ? active.name : null;
  const caret = focusName === 'q' ? active!.selectionStart : null;

  const { html: content, section, title } = page(a);
  main.innerHTML = content.toString();
  document.title = `${title} · EUDI Hub transparency viewer`;
  nav.innerHTML = html`<ul>${NAV.map(([href, label]) => html`<li><a href="#/${href}"${href === section ? html` aria-current="page"` : ''}>${label}</a></li>`)}</ul>`.toString();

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

function renderLangToggle(a: Analytics): void {
  const toggle = document.querySelector<HTMLElement>('#lang')!;
  const lang = preferredLang();
  toggle.innerHTML = html`<span class="visually-hidden">Language of purposes and descriptions</span>${(['en', 'de'] as const).map(
    (l) => html`<button type="button" data-lang="${l}" aria-pressed="${l === lang}">${l.toUpperCase()}</button>`,
  )}`.toString();
  toggle.onclick = (e) => {
    const l = (e.target as HTMLElement).closest<HTMLElement>('[data-lang]')?.dataset.lang;
    if (l === 'en' || l === 'de') {
      setPreferredLang(l);
      renderLangToggle(a);
      render(a);
    }
  };
}

async function start(): Promise<void> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}data/register.json`);
    if (!res.ok) throw new Error(`register.json answered ${res.status}`);
    const a = new Analytics((await res.json()) as Register);
    footer.innerHTML = html`Register state ${date(a.register.syncedAt)} · crawled nightly since ${date(a.register.snapshots[0])} ·
      source: <a href="https://api.eudi-hub.gov.de/transparency/v1/wallet-relying-parties" target="_blank" rel="noopener noreferrer">EUDI Hub transparency API</a> (live register, not the sandbox; <a href="https://eudi-hub.gov.de/api/docs" target="_blank" rel="noopener noreferrer">API documentation</a>).
      Not an official EUDI Hub service.`.toString();
    installTooltip();
    document.querySelector('.skip-link')?.addEventListener('click', (e) => {
      e.preventDefault();
      main.focus();
    });
    renderLangToggle(a);
    main.addEventListener('click', (e) => {
      const anchor = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-anchor]');
      if (anchor) {
        e.preventDefault();
        document.querySelector(anchor.getAttribute('href')!.replace(/^#/, '#'))?.scrollIntoView({ behavior: 'smooth' });
      }
    });
    window.addEventListener('hashchange', () => render(a));
    render(a);
  } catch (err) {
    main.innerHTML = html`<h1>Could not load the register</h1><p>${String(err)}</p><p>Run <code>npm run build:data</code> after a crawl.</p>`.toString();
  }
}

void start();

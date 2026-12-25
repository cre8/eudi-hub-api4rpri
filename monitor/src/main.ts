import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './style.css';
import { Api } from './lib/api.ts';
import type { Answer, Meta } from './lib/contract.ts';
import { Vocabulary } from './lib/vocabulary.ts';
import { pageOf } from './pages/index.ts';
import type { At, Sent } from './pages/page.ts';
import { installTooltip } from './ui/charts.ts';
import { errorNote, errorPage, errorTitle } from './ui/error.ts';
import { addressChanged, installForms, placeContent } from './ui/forms.ts';
import { installGraphHighlight } from './ui/graph.ts';
import { type Html, L, LH, date, dateTime, fragment, html, preferredLang, route, setPreferredLang } from './ui/dom.ts';
import { type Brought, type MoreList, addEntries, showMore } from './ui/more.ts';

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
    ['notify', L('Notifications', 'Benachrichtigungen')],
  ] as const;

const main = document.querySelector<HTMLElement>('#main')!;
const navEl = document.querySelector<HTMLElement>('#nav')!;
const footer = document.querySelector<HTMLElement>('#footer')!;
const notice = document.querySelector<HTMLElement>('#notice')!;

/** What stands in <main>, so that a language switch can draw it again without a request. */
interface View {
  at: At;
  section: string;
  /** Not there for the page that says that nothing could be loaded. */
  v?: Vocabulary;
  lists?: Record<string, MoreList<unknown>>;
  /** What "Show more" has added since, in that order. */
  brought?: Brought[];
  /** The page's form, if it sends something. */
  form?: { keep(form: HTMLFormElement): void; send(form: HTMLFormElement, button: string): Promise<Sent | void> } | undefined;
  /** It is on its way: another click sends nothing. */
  sending?: boolean;
  title(): string;
  content(): Html;
}

let view: View | undefined;
/** The latest navigation, by number. Whatever an earlier one still brings is dropped. */
let latest = 0;
/** The results of the search could not be loaded; the form and the page before them are still there. */
let resultsMissing = false;
let vocabulary: Vocabulary | undefined;
/** The answer it was made from. */
let vocabularyData: unknown;
let meta: Meta | undefined;
/** The hub publishes about every two hours. When its latest data is older than this, something is broken on the way. */
const OLD_MS = 24 * 3_600_000;
/** The path whose page was shown last: with the same one, only parameters have changed and the visitor stays where they are. */
let lastPath = '';

const decode = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

function parseHash(): At {
  const [p = '', q = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const [section = '', id = ''] = p.split('/').filter(Boolean).map(decode);
  const query = new URLSearchParams(q);
  return { section, id, params: Object.fromEntries(query), query };
}

function noteAnswer(answer: Answer<unknown>): void {
  meta = answer.meta;
}

/** The names for the ids in all answers. An older vocabulary is better than none. */
async function loadVocabulary(): Promise<Vocabulary> {
  try {
    const { data } = await new Api((answer) => (meta ??= answer.meta)).vocabulary();
    if (data !== vocabularyData) vocabulary = new Vocabulary((vocabularyData = data));
  } catch (err) {
    if (!vocabulary) throw err;
  }
  return vocabulary!;
}

/** Interface parts outside <main>: navigation, language switch, skip link. */
function renderChrome(section: string): void {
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
  renderState();
}

/** What the page says about the state of its data. Before the first answer that is nothing. */
function renderState(): void {
  const synced = dateTime(meta?.hubSyncedAt);
  document.querySelector('#sync')!.textContent = meta ? L(`Synced ${synced}`, `Stand ${synced}`) : '';

  const api = html`<a href="${API}" target="_blank" rel="noopener noreferrer">${L('EUDI Hub transparency API', 'Transparenz-API des EUDI Hub')}</a>`;
  const docs = html`<a href="${DOCS}" target="_blank" rel="noopener noreferrer">${L('API documentation', 'API-Dokumentation')}</a>`;
  const privacy = vocabulary?.links.privacy;
  const notes = privacy ? html` <a href="${privacy}">${L('Privacy notice', 'Datenschutzhinweise')}</a>` : '';
  footer.innerHTML = LH(
    html`${meta ? `Register state ${synced} · changes recorded since ${date(meta.historySince)} · source` : 'Source'}: ${api} (live register, not the sandbox; ${docs}). Not an official EUDI Hub service.${notes}`,
    html`${meta ? `Registerstand ${synced} · Änderungen aufgezeichnet seit ${date(meta.historySince)} · Quelle` : 'Quelle'}: ${api} (Live-Register, nicht die Sandbox; ${docs}). Kein offizieller Dienst des EUDI Hub.${notes}`,
  ).toString();

  const text =
    meta && Date.now() - Date.parse(meta.hubSyncedAt) > OLD_MS
      ? L(`The register data is out of date: this is the state of ${synced}.`, `Die Registerdaten sind nicht aktuell: Dies ist der Stand vom ${synced}.`)
      : '';
  // Read aloud when it changes, so it is only touched then.
  if (notice.textContent !== text) notice.textContent = text;
}

/** Draws the view. `sameData`: again, after a language switch. */
function show(next: View, sameData = false): void {
  if (next.v) next.v.lang = preferredLang();
  const title = next.title();
  const content = next.content().toString();
  placeContent(main, content, sameData);
  // Before anything asks for the layout: the page keeps its height, and so the visitor their place.
  for (const b of next.brought ?? []) {
    const button = main.querySelector<HTMLButtonElement>(`button[data-more="${CSS.escape(b.more)}"]`);
    if (button) addEntries(button, { v: next.v!, at: next.at, lists: next.lists! }, b);
  }
  main.removeAttribute('aria-busy');
  resultsMissing = false;
  view = next;
  document.title = `${title} · EUDI Hub Monitor`;
  renderChrome(next.section);
}

/** A new page begins at its top, with the focus on its heading. `y`: where the visitor was in it before. */
function arrive(path: string, y?: number): void {
  if (path !== lastPath) {
    window.scrollTo(0, 0);
    main.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
  }
  if (y !== undefined) window.scrollTo(0, y);
  lastPath = path;
}

function showError(err: unknown, at: At, section: string): void {
  console.error(err);
  const form = main.querySelector('#search-form');
  if (form && at.section === 'search') {
    // Keep the form and what is being typed into it.
    while (form.nextSibling) form.nextSibling.remove();
    form.after(fragment(errorNote(err).toString()));
    main.removeAttribute('aria-busy');
    resultsMissing = true;
    renderState();
    return;
  }
  show({ at, section, title: errorTitle, content: () => errorPage(err) });
  lastPath = '';
  arrive('error');
}

/**
 * Loads and shows what the address says. Until the answers are there the page before stays,
 * and when the visitor goes on in the meantime they are dropped.
 * `moved`: the address is another one, or the site was just opened.
 */
async function navigate(moved = false): Promise<void> {
  const mine = ++latest;
  const at = parseHash();
  const path = location.hash.split('?')[0] ?? '';
  // A step in the history knows where the visitor was. Not used between two pages: those begin at the top.
  const y = moved && (!view || path === lastPath) ? (history.state as { y?: number } | null)?.y : undefined;
  const page = pageOf(at.section);
  const answers: Answer<unknown>[] = [];
  main.setAttribute('aria-busy', 'true');
  try {
    const [v, data] = await Promise.all([loadVocabulary(), page.load(new Api((answer) => answers.push(answer)), at)]);
    if (mine !== latest) return;
    answers.forEach(noteAnswer);
    const { lists, form } = page;
    show({
      at, section: page.section, v, lists,
      title: () => page.title(v, data, at), content: () => page.render(v, data, at),
      form: form && { keep: (f) => form.keep(data, f), send: (f, button) => form.send(data, f, button) },
    });
    arrive(path, y);
  } catch (err) {
    if (mine !== latest) return;
    showError(err, at, page.section);
  }
}

/** Sends the form of the page and shows what came of it, or what went wrong. */
async function sendForm(form: HTMLFormElement, button: HTMLButtonElement | null): Promise<void> {
  const shown = view;
  if (!shown?.form || shown.sending) return;
  const address = location.hash;
  shown.sending = true;
  button?.setAttribute('aria-disabled', 'true');
  let sent: Sent | void;
  try {
    sent = await shown.form.send(form, button?.value ?? '');
  } finally {
    shown.sending = false;
  }
  if (view !== shown || location.hash !== address) {
    if (!sent?.once) return;
    latest++; // drops the page that may be on its way
    history.pushState(null, '', address);
    lastPath = address.split('?')[0] ?? '';
  }
  if (sent?.address) history.replaceState(null, '', sent.address);
  show(shown, true);
  const result = main.querySelector<HTMLElement>('[data-problem], [data-result]');
  if (result) result.focus();
  else {
    window.scrollTo(0, 0);
    main.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
  }
}

function start(): void {
  // The page before is still there when the browser would scroll to where the next one was left.
  // So the position is kept here, for a reload and for the back button between two selections on one page.
  history.scrollRestoration = 'manual';
  let resting: number | undefined;
  window.addEventListener('scroll', () => {
    clearTimeout(resting);
    resting = window.setTimeout(() => {
      if (!main.hasAttribute('aria-busy')) history.replaceState({ y: window.scrollY }, '');
    }, 100);
  });
  installTooltip();
  installGraphHighlight();
  installForms(main, () => void navigate());
  document.querySelector('.skip-link')?.addEventListener('click', (e) => {
    e.preventDefault();
    main.focus();
  });
  document.querySelector<HTMLElement>('#lang')!.addEventListener('click', (e) => {
    const l = (e.target as HTMLElement).closest<HTMLElement>('[data-lang]')?.dataset.lang;
    if ((l === 'en' || l === 'de') && l !== preferredLang()) {
      setPreferredLang(l);
      const loading = main.hasAttribute('aria-busy');
      const retry = resultsMissing;
      const form = main.querySelector<HTMLFormElement>('form[data-send]');
      if (form) view?.form?.keep(form);
      if (view) show(view, true);
      else renderChrome(pageOf(parseHash().section).section);
      if (loading) main.setAttribute('aria-busy', 'true');
      if (retry) void navigate();
      document.querySelector<HTMLElement>(`#lang [data-lang="${l}"]`)?.focus();
    }
  });
  main.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const anchor = target.closest<HTMLAnchorElement>('a[data-anchor]');
    if (anchor) {
      e.preventDefault();
      document.querySelector(anchor.getAttribute('href')!)?.scrollIntoView({ behavior: 'smooth' });
    }
    if (target.closest('[data-retry]')) void navigate();
    const again = target.closest<HTMLAnchorElement>('a[data-again]');
    if (again) {
      // Also from the same address, and as a page of its own: at its top, with the focus on its heading.
      e.preventDefault();
      lastPath = '';
      if (location.hash === again.hash) void navigate();
      else location.hash = again.hash;
    }
    const more = target.closest<HTMLButtonElement>('button[data-more]');
    const shown = view;
    if (more && shown?.v && shown.lists) {
      void showMore(
        more,
        { v: shown.v, at: shown.at, lists: shown.lists },
        (answer) => {
          if (view !== shown) return;
          noteAnswer(answer);
          renderState();
        },
        (brought) => (shown.brought ??= []).push(brought),
      );
    }
  });
  for (const type of ['input', 'change']) {
    main.addEventListener(type, (e) => {
      const form = (e.target as HTMLElement).closest<HTMLFormElement>('form[data-send]');
      if (form) view?.form?.keep(form);
    });
  }
  main.addEventListener('submit', (e) => {
    const form = (e.target as HTMLElement).closest<HTMLFormElement>('form[data-send]');
    if (!form) return;
    e.preventDefault();
    void sendForm(form, e.submitter as HTMLButtonElement | null);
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
  window.addEventListener('hashchange', () => {
    clearTimeout(resting);
    addressChanged();
    void navigate(true);
  });
  // The navigation works before the first answer, and without one.
  renderChrome(pageOf(parseHash().section).section);
  void navigate(true);
}

start();

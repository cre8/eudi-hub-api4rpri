import { fragment, route } from './dom.ts';

/** Forms whose fields are the parameters of the page's address, so that every selection can be linked. */
const FORMS = '#search-form, form[data-nav]';

/** Runs while the visitor is typing; what the field holds is then newer than the address. */
let typing: number | undefined;
/** The address the form wrote last. As long as it is the current one, the form is up to date by itself. */
let written: string | undefined;

function stopTyping(): void {
  clearTimeout(typing);
  typing = undefined;
}

/** The address has changed. By a link or the back button, not by a form: what the fields held no longer counts. */
export function addressChanged(): void {
  stopTyping();
  if (location.hash !== written) written = undefined;
}

function addressOf(form: HTMLFormElement): string {
  const params = Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v)]));
  return route(form.dataset.nav ?? 'search', params);
}

/** Keeps the address in step with the forms of the pages, also of pages that are drawn later. */
export function installForms(main: HTMLElement, navigate: () => void): void {
  const search = () => {
    stopTyping();
    const form = main.querySelector<HTMLFormElement>('#search-form');
    if (!form) return;
    const target = addressOf(form);
    const changed = location.hash !== target;
    // Not a step in the history: one search is many of these.
    if (changed) history.replaceState(null, '', target);
    written = location.hash;
    if (changed) navigate();
  };
  main.addEventListener('input', (e) => {
    const field = e.target as HTMLElement;
    if (!field.closest('#search-form')) return;
    stopTyping();
    if (field.tagName === 'INPUT') typing = window.setTimeout(search, 200);
    else search();
  });
  main.addEventListener('change', (e) => {
    const form = (e.target as HTMLElement).closest<HTMLFormElement>('form[data-nav]');
    if (!form) return;
    location.hash = addressOf(form);
    written = location.hash;
  });
  main.addEventListener('submit', (e) => {
    const form = (e.target as HTMLElement).closest<HTMLFormElement>('#search-form, form[data-go]');
    if (!form) return;
    e.preventDefault();
    if (form.matches('[data-go]')) {
      location.hash = route('search', { q: String(new FormData(form).get('q') ?? '').trim() });
      return;
    }
    search();
    // On phones, close the keyboard so the results can be seen.
    (document.activeElement as HTMLElement | null)?.blur();
  });
}

type Control = HTMLInputElement | HTMLSelectElement;
const isControl = (el: Element | null): el is Control => el instanceof HTMLInputElement || el instanceof HTMLSelectElement;

/** Puts the content of `next` around `keep`, which stays in the document the whole time; `twin` is its counterpart in `next`. */
function replaceAround(old: Element, next: Element | DocumentFragment, keep: Element, twin: Element): void {
  const oldPart = [...old.children].find((c) => c.contains(keep))!;
  const nextPart = [...next.children].find((c) => c.contains(twin))!;
  for (const node of [...old.childNodes]) if (node !== oldPart) node.remove();
  let place = (node: Node) => oldPart.before(node);
  for (const node of [...next.childNodes]) {
    if (node === nextPart) place = (n) => old.append(n);
    else place(node);
  }
  if (oldPart !== keep) replaceAround(oldPart, nextPart, keep, twin);
}

/**
 * Shows new content in <main>. Where the same form is there before and after, its use goes on:
 * answers arrive while the visitor types or has a list open, so the field in use is not replaced.
 * A field that is taken out and put back loses an unfinished character (accents, phone keyboards).
 * `sameData`: only the language has changed, and with it the texts of the fields.
 */
export function placeContent(main: HTMLElement, content: string, sameData = false): void {
  const next = fragment(content);
  const form = main.querySelector<HTMLFormElement>(FORMS);
  const nextForm = next.querySelector<HTMLFormElement>(FORMS);
  if (!form || !nextForm || form.dataset.nav !== nextForm.dataset.nav) {
    main.replaceChildren(next);
    return;
  }

  // The "More filters" toggle stays as the visitor left it.
  const details = form.querySelector('details');
  const nextDetails = nextForm.querySelector('details');
  if (details && nextDetails) nextDetails.open = details.open;

  // A link or the back button can lead here as well; then the address says what the fields hold.
  const ahead = sameData || typing !== undefined || location.hash === written;
  const values = ahead ? [...new FormData(form)].map(([k, v]) => [k, String(v)] as const) : [];
  const active = form.contains(document.activeElement) ? document.activeElement : null;
  const twin = isControl(active)
    ? [...nextForm.elements].filter(isControl).find((el) => el.name === active.name)
    : active?.matches('summary')
      ? nextForm.querySelector<HTMLElement>('summary')
      : null;
  const caret = active instanceof HTMLInputElement ? active.selectionStart : null;

  if (twin && isControl(active) && ahead && !sameData) replaceAround(main, next, active, twin);
  else {
    main.replaceChildren(next);
    twin?.focus({ preventScroll: true });
  }
  const shown = main.querySelector<HTMLFormElement>(FORMS)!;
  for (const [name, value] of values) {
    const field = shown.elements.namedItem(name);
    if (!(field instanceof Element) || !isControl(field) || field === active || field.value === value) continue;
    // A select without such an option would show nothing.
    if (field instanceof HTMLInputElement || [...field.options].some((o) => o.value === value)) field.value = value;
  }
  if (twin instanceof HTMLInputElement && twin.isConnected && caret !== null) twin.setSelectionRange(caret, caret);
}

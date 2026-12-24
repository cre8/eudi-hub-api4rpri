import { Api, type Received, type Slice } from '../lib/api.ts';
import type { Answer, Page } from '../lib/contract.ts';
import type { Vocabulary } from '../lib/vocabulary.ts';
import type { At } from '../pages/page.ts';
import { type Html, L, fmt, fragment, html } from './dom.ts';
import { errorText } from './error.ts';

/** How a cut list goes on. `arg` is the part of the button's name after the colon, e.g. the rule in `findings:no-claims`. */
export interface MoreList<T> {
  load(api: Api, at: At, arg: string, slice: Required<Slice>): Promise<Answer<Page<T>>>;
  /** The entries as they stand in the list. `last` is the entry before them, for lists that group neighbours. */
  items(v: Vocabulary, items: T[], at: At, arg: string, last: Element | null): Html;
}

/**
 * The button below a cut list, or nothing when the list is complete. It must directly follow the
 * element that holds the entries; for a table that is its wrapper, as dataTable makes it.
 * `name` is a key of the page's `lists`, with `:<arg>` where one page has several lists of a kind.
 * `state` is meta.state of the answer that the entries come from.
 */
export function moreButton(name: string, page: Page<unknown>, state: string): Html | '' {
  const shown = page.offset + page.items.length;
  const left = page.total - shown;
  // An empty page at the end: the total counts entries the list does not have.
  if (left <= 0 || (page.items.length === 0 && page.offset > 0)) return '';
  const n = fmt(Math.min(left, page.limit));
  return html`<p class="more"><button type="button" class="button" data-more="${name}" data-offset="${shown}" data-limit="${page.limit}" data-state="${state}">${
    shown > 0 ? L(`Show ${n} more`, `${n} weitere anzeigen`) : L(`Show ${n}`, `${n} anzeigen`)
  }</button> <span class="count">${L(`${fmt(shown)} of ${fmt(page.total)}`, `${fmt(shown)} von ${fmt(page.total)}`)}</span></p>`;
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * The next page of a list, or its first page when the register has changed since: entries of two
 * states in one list could be missing or stand there twice. Caches on the way can still hold
 * an older answer and renew it when asked, hence the second and third try.
 */
export async function nextPage<T>(
  load: (offset: number, fresh: boolean) => Promise<Answer<Page<T>>>,
  offset: number,
  state: string,
  wait: (ms: number) => Promise<void> = pause,
): Promise<{ answer: Answer<Page<T>>; restart: boolean }> {
  const next = await load(offset, false);
  if (next.meta.state === state) return { answer: next, restart: false };
  let first: Answer<Page<T>> | undefined;
  for (const ms of [0, 1000, 2000]) {
    if (ms) await wait(ms);
    const [start, again] = await Promise.all([load(0, true), load(offset, true)]);
    if (again.meta.state === state) return { answer: again, restart: false };
    first = start;
    if (start.meta.state === again.meta.state) break;
  }
  return { answer: first!, restart: true };
}

/** What a button has brought, so that it can be drawn again in the other language. */
export interface Brought {
  /** The button's name. */
  more: string;
  answer: Answer<Page<unknown>>;
  restart: boolean;
}

interface Shown {
  v: Vocabulary;
  at: At;
  lists: Record<string, MoreList<unknown>>;
}

const listOf = (more: string, lists: Shown['lists']) => {
  const colon = more.indexOf(':');
  return { list: lists[colon < 0 ? more : more.slice(0, colon)], arg: colon < 0 ? '' : more.slice(colon + 1) };
};

/** Puts the entries at the end of the button's list, or in place of it, and gives the first of them. */
export function addEntries(button: HTMLButtonElement, { v, at, lists }: Shown, { more, answer, restart }: Brought): HTMLElement | null {
  const { list, arg } = listOf(more, lists);
  const box = button.closest('.more')!;
  const before = box.previousElementSibling!;
  const holder = before.querySelector('tbody') ?? before;
  const added = fragment(list!.items(v, answer.data.items, at, arg, restart ? null : holder.lastElementChild).toString());
  const first = added.firstElementChild as HTMLElement | null;
  if (restart) holder.replaceChildren(added);
  else holder.append(added);
  box.replaceWith(fragment(moreButton(more, answer.data, answer.meta.state).toString()));
  return first;
}

/** Loads what the button stands for and puts it at the end of the list. */
export async function showMore(
  button: HTMLButtonElement,
  shown: Shown,
  onAnswer: (answer: Received<unknown>) => void,
  onAdded: (brought: Brought) => void,
): Promise<void> {
  // Not `disabled`: that would take the focus away from whoever pressed it with the keyboard.
  if (button.getAttribute('aria-disabled') === 'true') return;
  const { more = '', offset, limit, state = '' } = button.dataset;
  const { list, arg } = listOf(more, shown.lists);
  const box = button.closest('.more');
  if (!list || !box?.previousElementSibling) throw new Error(`Nothing to load for the button "${more}"`);

  button.setAttribute('aria-disabled', 'true');
  box.querySelector('[role="alert"]')?.remove();
  try {
    const { answer, restart } = await nextPage(
      (from, fresh) => list.load(new Api(onAnswer, fresh), shown.at, arg, { offset: from, limit: Number(limit) }),
      Number(offset),
      state,
    );
    // The page was left or drawn again in the meantime.
    if (!button.isConnected) return;
    const focused = document.activeElement === button;
    const brought = { more, answer, restart };
    const first = addEntries(button, shown, brought);
    onAdded(brought);
    // Whoever reads on with the keyboard goes on at the first new entry, not behind all of them.
    if (focused && first) {
      first.tabIndex = -1;
      first.focus({ preventScroll: !restart });
    }
  } catch (err) {
    console.error(err);
    if (!button.isConnected) return;
    button.removeAttribute('aria-disabled');
    box.append(fragment(html` <span class="more-error" role="alert">${errorText(err)}</span>`.toString()));
  }
}

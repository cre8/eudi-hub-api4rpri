import type { Api } from '../lib/api.ts';
import type { Vocabulary } from '../lib/vocabulary.ts';
import type { Html } from '../ui/dom.ts';
import type { MoreList } from '../ui/more.ts';

/** Where the visitor is: `#/<section>/<id>?<params>`. */
export interface At {
  section: string;
  id: string;
  params: Record<string, string>;
  /** The same with every value of a parameter that is there several times. */
  query: URLSearchParams;
}

/**
 * A page asks for its data and draws it, in two steps: a language switch draws the same data again.
 * `title` and `render` read nothing but their arguments and the current language.
 */
export interface PageModule<D> {
  /** The navigation entry that is marked as the current one. */
  section: string;
  /** Ask with the given `api`, so that the sync time and an outage can be shown with the page. */
  load(api: Api, at: At): Promise<D>;
  title(v: Vocabulary, data: D, at: At): string;
  render(v: Vocabulary, data: D, at: At): Html;
  /** What the buttons made by moreButton load, by their name. */
  lists?: Record<string, MoreList<unknown>>;
  /**
   * For a page with a form that sends something (`<form data-send>`). What is typed and what came of it
   * are kept in the page's data, so that a language switch draws them again.
   */
  form?: {
    /** After every input, and before the page is drawn again. */
    keep(data: D, form: HTMLFormElement): void;
    /** The page is drawn again when it is done. `button`: the value of the one that was pressed. */
    send(data: D, form: HTMLFormElement, button: string): Promise<Sent | void>;
  };
}

export interface Sent {
  /** The page now has this address. */
  address?: string;
  /** What came of it is shown only once: visitors who have gone on in the meantime are brought back to it. */
  once?: boolean;
}

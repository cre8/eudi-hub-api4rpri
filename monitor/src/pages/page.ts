import type { Api } from '../lib/api.ts';
import type { Vocabulary } from '../lib/vocabulary.ts';
import type { Html } from '../ui/dom.ts';
import type { MoreList } from '../ui/more.ts';

/** Where the visitor is: `#/<section>/<id>?<params>`. */
export interface At {
  section: string;
  id: string;
  params: Record<string, string>;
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
}

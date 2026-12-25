import { type Html, L, html } from '../ui/dom.ts';
import { changesPage } from './changes.ts';
import { credentialPage, credentialsPage } from './credentials.ts';
import { ecosystemPage } from './ecosystem.ts';
import { fieldPage, fieldsPage } from './fields.ts';
import { linksPage } from './links.ts';
import { confirmPage, notifyPage, unsubscribePage, webhookPage } from './notify.ts';
import { overviewPage } from './overview.ts';
import type { PageModule } from './page.ts';
import { privacyPage } from './privacy.ts';
import { qualityPage } from './quality.ts';
import { rpPage } from './rp.ts';
import { searchPage } from './search.ts';

/** The pages by the first part of the address. */
const PAGES: Record<string, PageModule<unknown>> = {
  '': overviewPage,
  search: searchPage,
  rp: rpPage,
  credentials: credentialsPage,
  credential: credentialPage,
  fields: fieldsPage,
  field: fieldPage,
  links: linksPage,
  ecosystem: ecosystemPage,
  changes: changesPage,
  quality: qualityPage,
  notify: notifyPage,
  webhook: webhookPage,
  privacy: privacyPage,
  // The links in mails lead to these two.
  confirm: confirmPage,
  unsubscribe: unsubscribePage,
};

const unknownPage: PageModule<null> = {
  section: '',
  load: async () => null,
  title: () => L('Not found', 'Nicht gefunden'),
  render: (): Html =>
    html`<h1 tabindex="-1">${L('Not found', 'Nicht gefunden')}</h1><p><a href="#/">${L('Back to the overview', 'Zurück zur Übersicht')}</a></p>`,
};

export const pageOf = (section: string): PageModule<unknown> => (Object.hasOwn(PAGES, section) ? PAGES[section]! : unknownPage);

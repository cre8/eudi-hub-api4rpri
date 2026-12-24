import { ApiError } from '../lib/api.ts';
import { type Html, L, html } from './dom.ts';
import { pageHeader } from './parts.ts';

/** What went wrong, for a visitor. The technical message goes to the console. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError && err.status === 0) {
    return L(
      'The register service does not answer. Please check your connection or try again in a moment.',
      'Der Registerdienst antwortet nicht. Bitte prüfen Sie Ihre Verbindung oder versuchen Sie es gleich noch einmal.',
    );
  }
  return L(
    'The register service has a problem at the moment. Please try again in a few minutes.',
    'Der Registerdienst hat gerade ein Problem. Bitte versuchen Sie es in ein paar Minuten noch einmal.',
  );
}

export const errorTitle = () => L('Could not load the register', 'Das Register konnte nicht geladen werden');

const errorBody = (err: unknown): Html =>
  html`<p>${errorText(err)}</p><p><button type="button" class="button" data-retry>${L('Try again', 'Erneut versuchen')}</button></p>`;

export const errorPage = (err: unknown): Html => html`${pageHeader(errorTitle())}<div>${errorBody(err)}</div>`;

/** The same inside a page that stays, in place of its results. */
export const errorNote = (err: unknown): Html => html`<div role="alert"><h2>${errorTitle()}</h2>${errorBody(err)}</div>`;

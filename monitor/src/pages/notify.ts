import { type Offer, type Subscribed, type Subscription, type SubscriptionFilter, ApiError, orNull, subscriptions } from '../lib/api.ts';
import type { CredentialsStats, Party } from '../lib/contract.ts';
import { type Choice, chosenOf, filterOf } from '../lib/notify.ts';
import type { Vocabulary } from '../lib/vocabulary.ts';
import { type Html, L, dateTime, extLink, html, plural, route } from '../ui/dom.ts';
import { errorText } from '../ui/error.ts';
import { MAX_TYPES, formatLabel, pageHeader, requestsFeedHref } from '../ui/parts.ts';
import type { PageModule } from './page.ts';

/** What to say instead of an error of the service that visitors can do something about. */
type Problem = 'nothing-chosen' | 'too-many-types' | { error: unknown };

/** `subscribing` has a limit of its own per hour; the others have one per minute. */
function problemText(problem: Problem, { notThere, subscribing }: { notThere?: string; subscribing?: boolean }): string {
  if (problem === 'nothing-chosen') return L('Please choose an organisation or at least one credential.', 'Bitte wählen Sie eine Organisation oder mindestens einen Nachweis.');
  if (problem === 'too-many-types') {
    return L(
      `That is too much for one subscription: together the credentials have more than ${MAX_TYPES} technical names. Please choose fewer.`,
      `Das ist zu viel für ein Abonnement: Die Nachweise haben zusammen mehr als ${MAX_TYPES} technische Namen. Bitte wählen Sie weniger aus.`,
    );
  }
  const { error } = problem;
  const status = error instanceof ApiError ? error.status : undefined;
  if (status === 404 && notThere) return notThere;
  if (status === 405) {
    return L('Notifications are turned off at the moment. Nothing was changed. Please try again later.', 'Die Benachrichtigungen sind zurzeit abgeschaltet. Es wurde nichts geändert. Bitte versuchen Sie es später noch einmal.');
  }
  if (status === 429) {
    return subscribing
      ? L('Too many attempts. Please try again in an hour.', 'Zu viele Versuche. Bitte versuchen Sie es in einer Stunde noch einmal.')
      : L('Too many attempts. Please try again in a minute.', 'Zu viele Versuche. Bitte versuchen Sie es in einer Minute noch einmal.');
  }
  if (status === 503) return L('No more subscriptions are accepted at the moment.', 'Zurzeit werden keine weiteren Abonnements angenommen.');
  if (status === 400 || status === 422) {
    const { message } = error as ApiError;
    return L(`The service did not accept this. ${message}`, `Der Dienst hat das nicht angenommen. Seine Meldung: ${message}`);
  }
  return errorText(error);
}

/** Gets the focus when it appears, so that it is read aloud. */
const problemNote = (problem: Problem | undefined, context: { notThere?: string; subscribing?: boolean }): Html | '' =>
  problem ? html`<p class="problem" role="alert" tabindex="-1" data-problem>${problemText(problem, context)}</p>` : '';

/* ---------- subscribing ---------- */

interface Notify {
  offer: Offer | null;
  /** Credentials in the register, the most requested first. */
  choices: (Choice & { requestedBy: number })[];
  /** The party the visitor comes from. */
  party: Pick<Party, 'wrpId' | 'name'> | null;
  draft: { identifier: string; ids: string[]; others: string; othersOpen: boolean; channel: 'email' | 'webhook'; email: string; url: string };
  problem?: Problem | undefined;
  done?: Subscribed;
}

/** Parameters: `party` (the id of its page), `identifier`, and `type` (repeatable) with technical names of credentials. */
export const notifyPage: PageModule<Notify> = {
  section: 'notify',
  async load(api, { params, query }) {
    const [{ data: stats }, { data: names }, party] = await Promise.all([api.credentials(), api.vocabulary(), params.party ? orNull(api.party(params.party)) : null]);
    const offer = names.links.subscribe ? await api.offer() : null;
    const typesOf = new Map(names.families.map((f) => [f.id, f.types]));
    const choices = stats.families.map((f: CredentialsStats['families'][number]) => ({ id: f.id, types: typesOf.get(f.id) ?? [], requestedBy: f.requestedBy })).filter((c) => c.types.length);
    const chosen = chosenOf(query.getAll('type'), choices);
    return {
      offer, choices, party: party?.data ?? null,
      draft: {
        // A party that has left the register has no page, but may come back.
        identifier: party?.data.wrpId ?? params.identifier ?? '',
        ...chosen, othersOpen: !!chosen.others,
        channel: offer?.channels.includes('email') ? 'email' : 'webhook', email: '', url: '',
      },
    };
  },
  title: (_v, { done }) => (!done ? L('Notifications', 'Benachrichtigungen') : done.token ? L('Webhook created', 'Webhook angelegt') : L('Please check your mailbox', 'Bitte sehen Sie in Ihr Postfach')),
  render: (v, data) => (data.done ? subscribed(v, data, data.done) : notify(v, data)),
  form: {
    keep(data, form) {
      const f = new FormData(form);
      const text = (name: string) => String(f.get(name) ?? '');
      const channel = f.get('channel') === 'webhook' || !data.offer?.channels.includes('email') ? 'webhook' : 'email';
      // The field of the other channel is turned off and not in the form's data: what it holds stays.
      data.draft = { identifier: text('identifier'), ids: f.getAll('credential').map(String), others: text('others'), othersOpen: !!form.querySelector('details')?.open, channel, email: String(f.get('email') ?? data.draft.email), url: String(f.get('url') ?? data.draft.url) };
      for (const part of form.querySelectorAll<HTMLFieldSetElement>('fieldset[data-channel]')) part.hidden = part.disabled = part.dataset.channel !== channel;
    },
    async send(data, form) {
      notifyPage.form!.keep(data, form);
      const { draft } = data;
      const filter = filterOf(draft.identifier, draft, data.choices);
      data.problem = undefined;
      if (!filter.identifier && !filter.credentialMeta) data.problem = 'nothing-chosen';
      else if ((filter.credentialMeta?.length ?? 0) > MAX_TYPES) data.problem = 'too-many-types';
      if (data.problem) return;
      try {
        data.done = await subscriptions.create({ channel: draft.channel, ...(draft.channel === 'email' ? { email: draft.email.trim() } : { url: draft.url.trim() }), filter });
        if (data.done.token) return { once: true };
      } catch (error) {
        data.problem = { error };
      }
    },
  },
};

function notify(v: Vocabulary, data: Notify): Html {
  const { offer, choices, party, draft, problem } = data;
  const about = filterOf(draft.identifier, draft, choices);
  return html`
    ${pageHeader(
      L('Notifications', 'Benachrichtigungen'),
      L(
        'Hear about it when an organisation asks wallets for a credential it has not asked for before. New data usually arrives within a few hours after the register has it.',
        'Erfahren Sie es, wenn eine Organisation einen Nachweis anfragt, den sie bisher nicht angefragt hat. Neue Daten kommen meist wenige Stunden nach dem Eintrag im Register an.',
      ),
    )}
    ${offer ? html`<section class="card"><h2>${L('Subscribe', 'Abonnieren')}</h2>${form(v, offer, choices, party, draft, problem)}</section>` : ''}
    <section class="card">
      <h2>${L('Follow with a feed reader', 'Mit einem Feedreader verfolgen')}</h2>
      <p>${L(
        'The feed has the latest new requests. You need no account and give no address.',
        'Der Feed enthält die neuesten Anfragen. Sie brauchen kein Konto und geben keine Adresse an.',
      )}${offer ? '' : ` ${L('Messages by email or webhook are not offered at the moment.', 'Nachrichten per E-Mail oder Webhook werden zurzeit nicht angeboten.')}`}</p>
      <p class="actions"><a class="button" href="${requestsFeedHref(v)}" type="application/atom+xml">${L('Feed of all new requests (Atom)', 'Feed aller neuen Anfragen (Atom)')}</a>${
        about.identifier || (about.credentialMeta && about.credentialMeta.length <= MAX_TYPES)
          ? html` <a href="${requestsFeedHref(v, { identifier: about.identifier, types: about.credentialMeta })}" type="application/atom+xml">${L('Only for', 'Nur für')} ${aboutText(v, about, choices, party)}</a>`
          : ''
      }</p>
    </section>
    ${offer
      ? html`<section class="card">
          <h2>${L('Unsubscribe', 'Abbestellen')}</h2>
          <p>${L('Every email has a link to unsubscribe.', 'Jede E-Mail hat einen Link zum Abbestellen.')} <a href="${route('webhook')}">${L('Check or delete a webhook', 'Einen Webhook prüfen oder löschen')}</a></p>
        </section>`
      : ''}`;
}

function form(v: Vocabulary, offer: Offer, choices: Notify['choices'], party: Notify['party'], draft: Notify['draft'], problem?: Problem): Html {
  const both = offer.channels.length > 1;
  const off = (channel: string) => (draft.channel === channel ? '' : html` hidden disabled`);
  const checked = (on: boolean) => (on ? html` checked` : '');
  const radio = (value: string, label: string) => html`<label class="choice"><input type="radio" name="channel" value="${value}"${checked(draft.channel === value)}><span>${label}</span></label>`;
  return html`<form class="send-form" data-send>
    <div class="field"><label for="notify-identifier">${L('Organisation (optional)', 'Organisation (freiwillig)')}</label>
      <input type="text" name="identifier" id="notify-identifier" value="${draft.identifier}" maxlength="500" autocomplete="off" spellcheck="false" aria-describedby="identifier-hint">
      <span class="hint" id="identifier-hint">${party && draft.identifier === party.wrpId ? html`<strong>${party.name}</strong>. ` : ''}${L(
        'Identifier or trade-register number of the organisation. The easiest way: choose “Notify me” on its page.',
        'Kennung oder Handelsregisternummer der Organisation. Am einfachsten: Wählen Sie „Benachrichtigen“ auf ihrer Seite.',
      )}</span></div>
    <fieldset>
      <legend>${L('Credentials (optional, any of these)', 'Nachweise (freiwillig, einer davon genügt)')}</legend>
      <div class="choices">${choices.map(
        (c) => html`<label class="choice"><input type="checkbox" name="credential" value="${c.id}"${checked(draft.ids.includes(c.id))}>
          <span>${v.familyLabel(c.id)} <span class="hint">${L(plural(c.requestedBy, 'asks for it', 'ask for it'), plural(c.requestedBy, 'fragt ihn an', 'fragen ihn an'))}</span></span></label>`,
      )}</div>
      <details${draft.othersOpen ? html` open` : ''}><summary>${L('Another credential by its technical name', 'Ein anderer Nachweis mit seinem technischen Namen')}</summary>
        <div class="field"><label for="notify-others">${L('vct or doctype, one per line', 'vct oder doctype, einer pro Zeile')}</label>
          <textarea name="others" id="notify-others" rows="3" maxlength="10000" autocomplete="off" spellcheck="false" aria-describedby="others-hint">
${draft.others}</textarea>
          <span class="hint" id="others-hint">${L('It has to match exactly, but need not be in the register yet.', 'Er muss genau übereinstimmen, braucht aber noch nicht im Register zu stehen.')}</span></div>
      </details>
    </fieldset>
    ${both ? html`<fieldset class="row"><legend>${L('Send it by', 'Senden per')}</legend>${radio('email', L('Email', 'E-Mail'))}${radio('webhook', 'Webhook')}</fieldset>` : ''}
    ${offer.channels.includes('email')
      ? html`<fieldset data-channel="email"${off('email')}><div class="field"><label for="notify-email">${L('Email address', 'E-Mail-Adresse')}</label>
          <input type="email" name="email" id="notify-email" value="${draft.email}" maxlength="254" autocomplete="email" required aria-describedby="email-hint">
          <span class="hint" id="email-hint">${L('You first get an email with a link to confirm. The emails are in English.', 'Sie bekommen zuerst eine E-Mail mit einem Link zum Bestätigen. Die E-Mails sind auf Englisch.')}</span></div></fieldset>`
      : ''}
    <fieldset data-channel="webhook"${off('webhook')}><div class="field"><label for="notify-url">${L('Address of your webhook', 'Adresse Ihres Webhooks')}</label>
      <input type="url" name="url" id="notify-url" value="${draft.url}" maxlength="2000" autocomplete="off" placeholder="https://" pattern="https://.*" required aria-describedby="url-hint">
      <span class="hint" id="url-hint">${L(
        'For software: it receives the news as JSON. It first gets a message with a “challenge” and has to return that value.',
        'Für Software: Er erhält die Neuigkeiten als JSON. Zuerst bekommt er eine Nachricht mit einer „challenge“ und muss diesen Wert zurückgeben.',
      )}</span></div></fieldset>
    ${offer.privacy_notice_url ? html`<p class="hint">${L('What happens with your data:', 'Was mit Ihren Daten geschieht:')} ${extLink(offer.privacy_notice_url, L('privacy notice', 'Datenschutzhinweise'))}</p>` : ''}
    ${problemNote(problem, { subscribing: true })}
    <p><button type="submit" class="button button-main">${L('Subscribe', 'Abonnieren')}</button></p>
  </form>`;
}

/** "Common Codes GmbH: PID, urn:x", for people. */
function aboutText(v: Vocabulary, { identifier, credentialMeta = [], credentialFormat }: SubscriptionFilter, choices: readonly Choice[], party: Notify['party']): string {
  const { ids, others } = chosenOf(credentialMeta, choices);
  const what = [...ids.map((id) => v.familyLabel(id)), ...others.split('\n').filter(Boolean)].join(', ');
  const who = identifier && identifier === party?.wrpId ? party.name : identifier;
  const about = [who, what].filter(Boolean).join(': ');
  return credentialFormat ? L(`${about} (only as ${formatLabel(credentialFormat)})`, `${about} (nur als ${formatLabel(credentialFormat)})`) : about;
}

const againButton = () => html`<p class="actions"><a class="button" href="${route('notify')}" data-again>${L('Subscribe to something else', 'Etwas anderes abonnieren')}</a></p>`;

function subscribed(v: Vocabulary, { choices, party }: Notify, done: Subscribed): Html {
  const about = html`<dl class="facts">
    <dt>${L('About', 'Worüber')}</dt><dd>${aboutText(v, done.filter, choices, party)}</dd>
    <dt>${L('Applies today to', 'Trifft heute zu auf')}</dt><dd>${
      done.wrp_count
        ? L(plural(done.wrp_count, 'organisation', 'organisations'), plural(done.wrp_count, 'Organisation', 'Organisationen'))
        : L('no organisation. If you did not expect that, check for typing errors.', 'keine Organisation. Falls Sie das nicht erwartet haben, prüfen Sie die Eingabe auf Tippfehler.')
    }</dd></dl>`;
  return done.token
    ? html`${pageHeader(L('Webhook created', 'Webhook angelegt'), L('It gets a message with every new request.', 'Er bekommt eine Nachricht bei jeder neuen Anfrage.'))}
      <section class="card"><h2>${L('Keep these two values', 'Bewahren Sie diese beiden Werte auf')}</h2>
        <p>${L('You need them to check or delete the webhook. The token is not shown again.', 'Sie brauchen sie, um den Webhook zu prüfen oder zu löschen. Das Token wird nicht noch einmal angezeigt.')}</p>
        <dl class="facts"><dt>ID</dt><dd><code>${done.id}</code></dd><dt>Token</dt><dd><code>${done.token}</code></dd></dl></section>
      <section class="card"><h2>${L('Your subscription', 'Ihr Abonnement')}</h2>${about}${againButton()}</section>`
    : html`${pageHeader(
        L('Please check your mailbox', 'Bitte sehen Sie in Ihr Postfach'),
        L(
          'If the address does not have this subscription yet, it now gets an email with a link to confirm. The link works for 48 hours.',
          'Falls die Adresse dieses Abonnement noch nicht hat, bekommt sie jetzt eine E-Mail mit einem Link zum Bestätigen. Der Link gilt 48 Stunden.',
        ),
      )}
      <section class="card"><h2>${L('Your subscription', 'Ihr Abonnement')}</h2>${about}${againButton()}</section>`;
}

/* ---------- the links in mails ---------- */

interface MailLink {
  id: string;
  token: string;
  done: boolean;
  choices: Choice[];
  /** What was confirmed. */
  filter?: SubscriptionFilter;
  problem?: Problem | undefined;
}

/** Only the button acts, because mail scanners open links. */
const mailLinkPage = (purpose: 'confirm' | 'unsubscribe', texts: (done: boolean) => { title: string; lead: string; button: string; notThere: string }): PageModule<MailLink> => ({
  section: 'notify',
  load: async (api, { id, params }) => ({ id, token: params.token ?? '', done: params.done === '1', choices: (await api.vocabulary()).data.families }),
  title: (_v, { done }) => texts(done).title,
  render: (v, { done, choices, filter, problem }) => {
    const { title, lead, button, notThere } = texts(done);
    return html`${pageHeader(title, lead)}${
      done
        ? html`${filter ? html`<dl class="facts"><dt>${L('About', 'Worüber')}</dt><dd>${aboutText(v, filter, choices, null)}</dd></dl>` : ''}<p><a href="${route('notify')}">${L('To the notifications', 'Zu den Benachrichtigungen')}</a></p>`
        : html`<form class="send-form" data-send>${problemNote(problem, { notThere })}<p><button type="submit" class="button button-main">${button}</button></p></form>`
    }`;
  },
  form: {
    keep: () => {},
    async send(data) {
      data.problem = undefined;
      try {
        const confirmed = await subscriptions[purpose](data.id, data.token);
        if (confirmed) data.filter = confirmed.filter;
        data.done = true;
        // The token need not stay in the address.
        return { address: route(purpose, { done: '1' }) };
      } catch (error) {
        data.problem = { error };
      }
    },
  },
});

export const confirmPage = mailLinkPage('confirm', (done) => ({
  title: done ? L('Subscription confirmed', 'Abonnement bestätigt') : L('Confirm your subscription', 'Abonnement bestätigen'),
  lead: done
    ? L('You now get an email when it happens. Every email has a link to unsubscribe.', 'Sie bekommen jetzt eine E-Mail, wenn es so weit ist. Jede E-Mail hat einen Link zum Abbestellen.')
    : L('Do you want to get emails about new requests for credentials?', 'Möchten Sie E-Mails über neue Anfragen von Nachweisen bekommen?'),
  button: L('Confirm the subscription', 'Abonnement bestätigen'),
  notThere: L('This link is no longer valid. Please subscribe again.', 'Dieser Link gilt nicht mehr. Bitte abonnieren Sie erneut.'),
}));

export const unsubscribePage = mailLinkPage('unsubscribe', (done) => ({
  title: done ? L('Unsubscribed', 'Abbestellt') : L('Unsubscribe', 'Abbestellen'),
  lead: done
    ? L('You get no more emails from this subscription, and it is deleted with your address.', 'Sie bekommen keine E-Mails mehr aus diesem Abonnement. Es ist mit Ihrer Adresse gelöscht.')
    : L('You will get no more emails from this subscription, and it is deleted with your address.', 'Sie bekommen dann keine E-Mails mehr aus diesem Abonnement, und es wird mit Ihrer Adresse gelöscht.'),
  button: L('Unsubscribe', 'Abbestellen'),
  notThere: L('This subscription does not exist any more.', 'Dieses Abonnement gibt es nicht mehr.'),
}));

/* ---------- a webhook ---------- */

interface Webhook {
  id: string;
  token: string;
  choices: Choice[];
  found?: Subscription | undefined;
  removed?: boolean;
  problem?: Problem | undefined;
}

export const webhookPage: PageModule<Webhook> = {
  section: 'notify',
  load: async (api) => ({ id: '', token: '', choices: (await api.vocabulary()).data.families }),
  title: () => L('Check or delete a webhook', 'Webhook prüfen oder löschen'),
  render: (v, { id, token, choices, found, removed, problem }) => html`
    ${pageHeader(
      L('Check or delete a webhook', 'Webhook prüfen oder löschen'),
      L('With the two values you got when you created it.', 'Mit den beiden Werten, die Sie beim Anlegen bekommen haben.'),
    )}
    ${removed ? html`<p tabindex="-1" data-result><strong>${L('The webhook is deleted.', 'Der Webhook ist gelöscht.')}</strong></p>` : ''}
    <form class="send-form" data-send>
      <label class="field"><span>ID</span><input type="text" name="id" id="webhook-id" value="${id}" maxlength="100" autocomplete="off" spellcheck="false" required></label>
      <label class="field"><span>Token</span><input type="text" name="token" id="webhook-token" value="${token}" maxlength="200" autocomplete="off" spellcheck="false" required></label>
      ${problemNote(problem, { notThere: L('There is no such webhook, or the token does not belong to it.', 'Diesen Webhook gibt es nicht, oder das Token gehört nicht dazu.') })}
      <p class="actions"><button type="submit" class="button button-main" value="read">${L('Check', 'Prüfen')}</button><button type="submit" class="button" value="remove">${L('Delete', 'Löschen')}</button></p>
    </form>
    ${found
      ? html`<section class="card"><h2 tabindex="-1" data-result>${L('This webhook', 'Dieser Webhook')}</h2><dl class="facts">
          <dt>Status</dt><dd>${{ active: L('active', 'aktiv'), paused: L('paused, because it did not answer for a week', 'angehalten, weil er eine Woche lang nicht geantwortet hat'), pending: L('not confirmed', 'nicht bestätigt') }[found.state] ?? found.state}</dd>
          <dt>${L('About', 'Worüber')}</dt><dd>${aboutText(v, found.filter, choices, null)}</dd>
          <dt>${L('Created', 'Angelegt')}</dt><dd>${dateTime(found.created_at)}</dd>
          <dt>${L('Last message', 'Letzte Nachricht')}</dt><dd>${found.last_delivery_at ? dateTime(found.last_delivery_at) : L('none yet', 'noch keine')}</dd>
          ${found.failure ? html`<dt>${L('Problem', 'Problem')}</dt><dd>${found.failure.reason} (${L(`since ${dateTime(found.failure.since)}`, `seit ${dateTime(found.failure.since)}`)})</dd>` : ''}
        </dl></section>`
      : ''}`,
  form: {
    keep(data, form) {
      const f = new FormData(form);
      data.id = String(f.get('id') ?? '');
      data.token = String(f.get('token') ?? '');
    },
    async send(data, form, button) {
      webhookPage.form!.keep(data, form);
      data.problem = data.found = undefined;
      data.removed = false;
      const [id, token] = [data.id.trim(), data.token.trim()];
      try {
        if (button === 'remove') {
          await subscriptions.remove(id, token);
          data.removed = true;
          data.id = data.token = '';
        } else data.found = await subscriptions.read(id, token);
      } catch (error) {
        data.problem = { error };
      }
    },
  },
};

import type { PrivacyNotice } from '../lib/contract.ts';
import { orNull } from '../lib/api.ts';
import { type Html, L, html, plural, route } from '../ui/dom.ts';
import { pageHeader } from '../ui/parts.ts';
import type { PageModule } from './page.ts';

/*
 * The privacy notice. It describes what the service does (src/notify, src/bootstrap.ts): a change there may need one here.
 * What only the operator knows comes from the settings PRIVACY_* of the service.
 */

const days = (n: number): string => L(plural(n, 'day', 'days'), plural(n, 'Tag', 'Tagen'));

/** Text of the operator, with its addresses as links. */
const withLinks = (text: string): (Html | string)[] =>
  text.split(/(https:\/\/[^\s<>()]*[^\s<>().,;:])/).map((part, i) => (i % 2 ? html`<a href="${part}" target="_blank" rel="noopener noreferrer">${part}</a>` : part));

function table(head: string[], rows: (string[] | false)[]): Html {
  return html`<div class="table-wrap" tabindex="0" role="region" aria-label="${head.join(', ')}"><table>
    <thead><tr>${head.map((h) => html`<th scope="col">${h}</th>`)}</tr></thead>
    <tbody>${rows.filter((r) => r !== false).map(([first, ...rest]) => html`<tr><th scope="row">${first}</th>${rest.map((c) => html`<td>${c}</td>`)}</tr>`)}</tbody>
  </table></div>`;
}

const title = (): string => L('Privacy notice', 'Datenschutzhinweise');

export function noticeText(n: PrivacyNotice): Html {
  const email = html`<a href="mailto:${n.email}">${n.email}</a>`;
  const consent = L('Your consent, Art. 6(1)(a) GDPR', 'Ihre Einwilligung, Art. 6 Abs. 1 Buchst. a DSGVO');
  const secure = L('Our legitimate interest in a secure service, Art. 6(1)(f) GDPR', 'Unser berechtigtes Interesse an einem sicheren Dienst, Art. 6 Abs. 1 Buchst. f DSGVO');
  const data = L('Data', 'Daten');

  const processors = [n.mail && L('the mail provider', 'der Mailanbieter'), n.hosting && L('the hosting provider', 'der Hostinganbieter')].filter(Boolean);
  const who = processors.join(L(' and ', ' und '));
  const contract =
    processors.length === 0 ? ''
    : L(
        `${who[0]!.toUpperCase()}${who.slice(1)} ${processors.length > 1 ? 'process' : 'processes'} the data on our behalf under a data processing agreement (Art. 28 GDPR). `,
        `${who[0]!.toUpperCase()}${who.slice(1)} ${processors.length > 1 ? 'verarbeiten' : 'verarbeitet'} die Daten in unserem Auftrag auf Grundlage eines Auftragsverarbeitungsvertrags (Art. 28 DSGVO). `,
      );

  return html`
    <section><h2>${L('Who is responsible', 'Wer verantwortlich ist')}</h2>
      <p>${n.operator}, ${n.address}<br>${L('Email', 'E-Mail')}: ${email}</p>
      ${n.officer ? html`<p>${L('Data protection officer', 'Datenschutzbeauftragte Person')}: ${n.officer}</p>` : ''}
      <p>${L(
        'The EUDI Hub Monitor is an unofficial service. It is not run by the operator of the EUDI Hub or on its behalf.',
        'Der EUDI Hub Monitor ist ein inoffizieller Dienst. Er wird nicht vom Betreiber des EUDI Hub oder in dessen Auftrag betrieben.',
      )}</p>
    </section>

    <section><h2>${L('When you visit the site', 'Wenn Sie die Website besuchen')}</h2>
      <p>${L(
        'Your browser sends your IP address and the address of the page or data it asks for, which can include your search terms. The server needs this to answer.',
        'Ihr Browser übermittelt Ihre IP-Adresse und die Adresse der angeforderten Seite oder Daten, die auch Ihre Suchbegriffe enthalten kann. Der Server braucht das, um zu antworten.',
      )} ${n.accessLogDays
        ? L(
            `Both are also written to an access log together with the time, to find faults and attacks. It is deleted after at most ${days(n.accessLogDays)}.`,
            `Beides wird mit dem Zeitpunkt auch in ein Zugriffsprotokoll geschrieben, um Störungen und Angriffe zu erkennen. Es wird nach höchstens ${days(n.accessLogDays)} gelöscht.`,
          )
        : L('No access log is kept.', 'Ein Zugriffsprotokoll wird nicht geführt.')} ${L(
        'The legal basis is our legitimate interest in running a secure website, Art. 6(1)(f) GDPR.',
        'Rechtsgrundlage ist unser berechtigtes Interesse am sicheren Betrieb der Website, Art. 6 Abs. 1 Buchst. f DSGVO.',
      )}</p>
      <p>${L(
        'The site sets no cookies, loads nothing from other providers and keeps no statistics about visitors. If you choose a language, your browser remembers it on your device until you delete the data of this website.',
        'Die Website setzt keine Cookies, lädt nichts von anderen Anbietern und führt keine Statistik über Besucher. Wenn Sie eine Sprache wählen, merkt sich Ihr Browser das auf Ihrem Gerät, bis Sie die Daten dieser Website löschen.',
      )}</p>
    </section>

    <section><h2>${L('When you subscribe to notifications', 'Wenn Sie Benachrichtigungen abonnieren')}</h2>
      <h3>${L('What is processed, and why', 'Was verarbeitet wird und wozu')}</h3>
      ${table([data, L('Purpose', 'Zweck'), L('Legal basis', 'Rechtsgrundlage')], [
        !!n.mail && [
          L('Email address before you confirm it', 'E-Mail-Adresse, bevor Sie sie bestätigen'),
          L('To ask whether the subscription is really wanted, and to prevent sign-ups by others', 'Zu fragen, ob das Abonnement wirklich gewünscht ist, und Anmeldungen durch andere zu verhindern'),
          L('Our legitimate interest in confirmed sign-ups, Art. 6(1)(f) GDPR', 'Unser berechtigtes Interesse an bestätigten Anmeldungen, Art. 6 Abs. 1 Buchst. f DSGVO'),
        ],
        [
          n.mail ? L('Email address, or the address (URL) of your webhook', 'E-Mail-Adresse oder Adresse (URL) Ihres Webhooks') : L('Address (URL) of your webhook', 'Adresse (URL) Ihres Webhooks'),
          L('To send you the notifications you asked for', 'Ihnen die gewünschten Benachrichtigungen zu senden'),
          consent,
        ],
        [L('The organisation and credentials you chose', 'Die gewählte Organisation und die gewählten Nachweise'), L('To send only what you asked for', 'Nur zu senden, was Sie abonniert haben'), consent],
        [
          L('Time of subscribing and confirming, time of the last message, delivery errors', 'Zeitpunkt von Anmeldung und Bestätigung, Zeitpunkt der letzten Nachricht, Zustellfehler'),
          L('To show that you confirmed the subscription, and to send failed messages again', 'Ihre Bestätigung nachzuweisen und fehlgeschlagene Nachrichten erneut zu senden'),
          L(
            'Our legitimate interest in being able to prove your consent (Art. 7(1) GDPR) and in reliable delivery, Art. 6(1)(f) GDPR',
            'Unser berechtigtes Interesse, Ihre Einwilligung nachweisen zu können (Art. 7 Abs. 1 DSGVO) und zuverlässig zuzustellen, Art. 6 Abs. 1 Buchst. f DSGVO',
          ),
        ],
        [
          L('IP address, and how often an address was used to subscribe', 'IP-Adresse und wie oft eine Adresse zur Anmeldung verwendet wurde'),
          L('To prevent abuse, such as sign-ups in the name of others', 'Missbrauch zu verhindern, etwa Anmeldungen im Namen anderer'),
          secure,
        ],
      ])}
      <p>${L(
        'You are not obliged to give an address or to choose an organisation or credentials, but without them no subscription is possible. IP address and times are recorded automatically. You can also follow the news with the feed, which needs no subscription.',
        'Sie sind nicht verpflichtet, eine Adresse anzugeben und eine Organisation oder Nachweise auszuwählen; ohne diese Angaben ist aber kein Abonnement möglich. IP-Adresse und Zeitpunkte werden automatisch erfasst. Sie können die Neuigkeiten auch über den Feed verfolgen, für den Sie kein Abonnement brauchen.',
      )}</p>
      <ul>
        ${n.mail ? html`<li><strong>${L('Email:', 'E-Mail:')}</strong> ${L(
          'you first get an email with a link to confirm. You get notifications only after you confirm. If you got such an email without having subscribed, someone else entered your address. You need not do anything: the address is deleted after 48 hours.',
          'Sie bekommen zuerst eine E-Mail mit einem Link zum Bestätigen. Erst nach Ihrer Bestätigung erhalten Sie Benachrichtigungen. Haben Sie eine solche E-Mail erhalten, ohne sich angemeldet zu haben, hat jemand anderes Ihre Adresse eingegeben. Sie müssen nichts tun: Die Adresse wird nach 48 Stunden gelöscht.',
        )}</li>` : ''}
        <li><strong>Webhook:</strong> ${L(
          'your address first gets a test message and has to answer it. After that the subscription is active.',
          'Ihre Adresse bekommt zuerst eine Testnachricht und muss sie beantworten. Danach ist das Abonnement aktiv.',
        )}</li>
      </ul>
      <p>${n.mail ? L(
        'The emails contain no tracking pixels, and we do not track whether you open them or which links you follow.',
        'Die E-Mails enthalten keine Zählpixel, und wir verfolgen nicht, ob Sie sie öffnen oder welche Links Sie anklicken.',
      ) : ''} ${L(
        'Your data is not used for advertising or profiling, and there is no automated decision-making.',
        'Ihre Daten werden nicht für Werbung oder zur Bildung von Profilen genutzt. Eine automatisierte Entscheidungsfindung findet nicht statt.',
      )}</p>

      <h3>${L('How long the data is kept', 'Wie lange die Daten gespeichert werden')}</h3>
      ${table([data, L('Deleted', 'Löschung')], [
        !!n.mail && [L('Subscription you did not confirm', 'Abonnement, das Sie nicht bestätigt haben'), L('48 hours after you subscribed', '48 Stunden nach der Anmeldung')],
        [L('Active subscription', 'Aktives Abonnement'), L('As soon as you unsubscribe', 'Sobald Sie es abbestellen')],
        [
          n.mail
            ? L('Subscription whose messages our mail provider or your webhook does not accept', 'Abonnement, dessen Nachrichten unser Mailanbieter oder Ihr Webhook nicht annimmt')
            : L('Subscription whose messages your webhook does not accept', 'Abonnement, dessen Nachrichten Ihr Webhook nicht annimmt'),
          [
            L('It is paused after 7 days of failed attempts and deleted 30 days later.', 'Es wird nach 7 Tagen mit erfolglosen Versuchen angehalten und 30 Tage später gelöscht.'),
            n.mail ? L(
              'The service does not notice when an email is accepted and only comes back later. The subscription then stays until it is unsubscribed or we delete it.',
              'Wird eine E-Mail angenommen und kommt erst später zurück, bemerkt der Dienst das nicht. Das Abonnement bleibt dann, bis es abbestellt wird oder wir es löschen.',
            ) : '',
          ].filter(Boolean).join(' '),
        ],
        [L('IP address used to limit requests', 'IP-Adresse zur Begrenzung der Anfragen'), L('Kept in memory only, as a hash, for about an hour after your last request', 'Nur im Arbeitsspeicher, als Hashwert, etwa eine Stunde nach Ihrer letzten Anfrage')],
        [
          n.mail ? L('Email address or webhook host, with the times of recent sign-ups', 'E-Mail-Adresse oder Webhook-Server mit den Zeitpunkten der letzten Anmeldungen') : L('Webhook host, with the times of recent sign-ups', 'Webhook-Server mit den Zeitpunkten der letzten Anmeldungen'),
          n.mail
            ? L('Kept in memory only, for about 24 hours (email) or one hour (webhook), also if you unsubscribe before', 'Nur im Arbeitsspeicher, etwa 24 Stunden (E-Mail) oder eine Stunde (Webhook), auch wenn Sie vorher abbestellen')
            : L('Kept in memory only, for about one hour, also if you unsubscribe before', 'Nur im Arbeitsspeicher, etwa eine Stunde, auch wenn Sie vorher abbestellen'),
        ],
        [
          L('The service’s own log: deliveries with a random subscription number, without your address', 'Protokoll des Dienstes: Zustellungen mit einer zufälligen Abonnementnummer, ohne Ihre Adresse'),
          L(`After at most ${days(n.logDays)}. Once a subscription is deleted, we can no longer link its number to you`, `Nach höchstens ${days(n.logDays)}. Ist ein Abonnement gelöscht, können wir seine Nummer nicht mehr Ihnen zuordnen`),
        ],
        !!n.mail && [L('Delivery logs of the mail provider', 'Versandprotokolle des Mailanbieters'), L(`After at most ${days(n.mail.logDays)}`, `Nach höchstens ${days(n.mail.logDays)}`)],
        !!n.mail && [
          L('Address that does not accept our emails, or whose owner reported one as spam', 'Adresse, die unsere E-Mails nicht annimmt oder von der aus eine als Spam gemeldet wurde'),
          L('The mail provider can keep it on a block list for longer, so that nothing more is sent to it. Write to us if you want it removed.', 'Der Mailanbieter kann sie länger auf einer Sperrliste behalten, damit nichts mehr an sie gesendet wird. Schreiben Sie uns, wenn sie entfernt werden soll.'),
        ],
      ])}
      <p>${L('Subscriptions are not included in the backups.', 'Die Abonnements sind nicht in den Sicherungskopien enthalten.')}</p>

      <h3>${L('Unsubscribing and withdrawing consent', 'Abbestellen und Einwilligung widerrufen')}</h3>
      <p>${L(
        'You can withdraw your consent at any time. This does not affect the lawfulness of processing before you withdraw it.',
        'Sie können Ihre Einwilligung jederzeit widerrufen. Die Rechtmäßigkeit der Verarbeitung, die bis zum Widerruf erfolgt ist, wird dadurch nicht berührt.',
      )}</p>
      <ul>
        ${n.mail ? html`<li><strong>${L('Email:', 'E-Mail:')}</strong> ${L('use the unsubscribe link in any notification.', 'Nutzen Sie den Link zum Abbestellen in jeder Benachrichtigung.')}</li>` : ''}
        <li><strong>Webhook:</strong> <a href="${route('webhook')}">${L('delete it here', 'Löschen Sie ihn hier')}</a>${L(', with the ID and token you got when you created it.', ', mit der ID und dem Token, die Sie beim Anlegen bekommen haben.')}</li>
        <li><strong>${L('Otherwise:', 'Sonst:')}</strong> ${L('write to', 'Schreiben Sie an')} ${email}.</li>
      </ul>
      <p>${L(
        'This deletes that subscription together with the address stored in it. If you have several subscriptions, unsubscribe from each one, or write to us and we will delete them all.',
        'Damit wird dieses Abonnement mit der darin gespeicherten Adresse gelöscht. Wenn Sie mehrere Abonnements haben, bestellen Sie jedes einzeln ab oder schreiben Sie uns, dann löschen wir alle.',
      )}</p>
    </section>

    <section><h2>${L('Who receives the data', 'Wer die Daten erhält')}</h2>
      <ul>
        <li><strong>Server:</strong> ${n.hosting
          ? L(`the service runs on a server at ${n.hosting}.`, `Der Dienst läuft auf einem Server bei ${n.hosting}.`)
          : L('the service runs on a server of our own.', 'Der Dienst läuft auf einem eigenen Server.')}</li>
        ${n.mail ? html`<li><strong>${L('Email delivery:', 'E-Mail-Versand:')}</strong> ${L(
          `${n.mail.provider} gets your email address and the content of the emails, and delivers them.`,
          `${n.mail.provider} erhält Ihre E-Mail-Adresse und den Inhalt der E-Mails und stellt sie zu.`,
        )}</li>` : ''}
        <li><strong>Webhook:</strong> ${L(
          'messages go to the address you entered, and so to whoever runs it. They do not act on our behalf.',
          'Die Nachrichten gehen an die Adresse, die Sie angegeben haben, und damit an deren Betreiber. Dieser handelt nicht in unserem Auftrag.',
        )}</li>
      </ul>
      <p>${contract}${n.transfer
        ? withLinks(L(n.transfer.en, n.transfer.de))
        : L(
            'Data is not transferred to countries outside the EU/EEA, except to a webhook that is run there.',
            'Daten werden nicht in Länder außerhalb der EU/des EWR übermittelt, außer an einen Webhook, der dort betrieben wird.',
          )}</p>
      <p>${L(
        'The service publishes how many subscriptions are active, unconfirmed, paused or failing, but nothing about individual ones.',
        'Der Dienst veröffentlicht, wie viele Abonnements aktiv, unbestätigt, angehalten oder von Zustellfehlern betroffen sind, aber nichts über einzelne.',
      )}</p>
    </section>

    <section><h2>${L('Your rights', 'Ihre Rechte')}</h2>
      <p>${L(
        'Under the GDPR you have the right to access (Art. 15), rectification (Art. 16), erasure (Art. 17), restriction of processing (Art. 18) and data portability (Art. 20).',
        'Nach der DSGVO haben Sie das Recht auf Auskunft (Art. 15), Berichtigung (Art. 16), Löschung (Art. 17), Einschränkung der Verarbeitung (Art. 18) und Datenübertragbarkeit (Art. 20).',
      )}</p>
      <p><strong>${L('Right to object (Art. 21):', 'Widerspruchsrecht (Art. 21):')}</strong> ${L(
        'you can object at any time, on grounds relating to your particular situation, to processing based on our legitimate interests (Art. 6(1)(f) GDPR).',
        'Sie können aus Gründen, die sich aus Ihrer besonderen Situation ergeben, jederzeit der Verarbeitung widersprechen, die auf unseren berechtigten Interessen beruht (Art. 6 Abs. 1 Buchst. f DSGVO).',
      )}</p>
      <p>${L('To use these rights, write to', 'Um diese Rechte auszuüben, schreiben Sie an')} ${email}. ${n.authority
        ? L(
            `You can also complain to a data protection authority, for example the one where you live or the one responsible for us: ${n.authority}.`,
            `Sie können sich außerdem bei einer Datenschutzaufsichtsbehörde beschweren, zum Beispiel an Ihrem Wohnort oder bei der für uns zuständigen: ${n.authority}.`,
          )
        : L('You can also complain to a data protection authority, for example the one where you live.', 'Sie können sich außerdem bei einer Datenschutzaufsichtsbehörde beschweren, zum Beispiel an Ihrem Wohnort.')}</p>
    </section>`;
}

export const privacyPage: PageModule<PrivacyNotice | null> = {
  section: 'privacy',
  load: (api) => orNull(api.privacy()),
  title,
  render: (_v, n) => html`${pageHeader(
    title(),
    n ? L('Which personal data is processed when you use the EUDI Hub Monitor and its notifications.', 'Welche personenbezogenen Daten verarbeitet werden, wenn Sie den EUDI Hub Monitor und seine Benachrichtigungen nutzen.') : undefined,
  )}
    ${n ? html`<div class="prose">${noticeText(n)}</div>` : html`<p>${L('No privacy notice has been set up here.', 'Hier sind keine Datenschutzhinweise hinterlegt.')} <a href="#/">${L('Back to the overview', 'Zurück zur Übersicht')}</a></p>`}`,
};

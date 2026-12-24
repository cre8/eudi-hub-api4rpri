import { Inject, Injectable } from '@nestjs/common';
import { Mailable, html } from '@nestjs/mail';
import { APP_CONFIG, AppConfig } from '../config';
import { AttestationFilter } from './attestation-filter.dto';
import { AttestationRequest } from './attestation-requests.service';
import { feedUrl, wrpPage } from './message';
import { Subscription, SubscriptionStore } from './subscription.store';

const MAX_LISTED = 50;

/** One line of limited length: names come from the register, and a header must not have line breaks. */
const line = (s: string, max = 100): string => {
  const t = s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  return [...t].length > max ? `${[...t].slice(0, max - 1).join('')}…` : t;
};

const footer = (cfg: AppConfig, extra: ReturnType<typeof html>) => html`
  <hr>
  <p>${extra} <a href="${cfg.notifications!.mail!.privacyNoticeUrl}">Privacy notice</a></p>
  ${cfg.mirror ? html`<p>This is an unofficial mirror of the EUDI Hub register. It is not run by the registrar or on its behalf.</p>` : ''}`;

/** Automatic mail: no out-of-office replies, please (RFC 3834). */
const AUTOMATIC = { 'Auto-Submitted': 'auto-generated' };

export interface Confirmation {
  subscription: Subscription;
  /** The filter names only values that are in the register. */
  known: boolean;
  requestedBy: number;
}

/** Asks the owner of the address whether they want the subscription. */
@Injectable()
export class ConfirmationMail implements Mailable<Confirmation> {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly store: SubscriptionStore,
  ) {}

  render({ subscription: s, known, requestedBy }: Confirmation) {
    const link = `${this.cfg.publicBaseUrl}/ui#/confirm/${s.id}/${this.store.token(s.id, 'confirm')}`;
    const { identifier, credentialMeta, credentialFormat } = s.filter;
    return {
      subject: 'Please confirm your subscription',
      headers: AUTOMATIC,
      html: html`
        <p>Someone, probably you, asked for notifications to this address when a relying party in the register of the EUDI Wallet newly requests an attestation.</p>
        ${known
          ? html`<ul>
              ${identifier !== undefined ? html`<li>Relying party: ${identifier}</li>` : ''}
              ${credentialMeta ? html`<li>Attestation: ${credentialMeta.join(' or ')}</li>` : ''}
              ${credentialFormat !== undefined ? html`<li>Format: ${credentialFormat}</li>` : ''}
            </ul>
            <p>Relying parties that match today: ${requestedBy}</p>`
          : // Not repeated here: the form could otherwise be used to send any text to any address.
            html`<p>The subscription names a relying party or an attestation that is not in the register today. You see it after confirming. If that is not what you expect, check for typing errors.</p>`}
        <p><a href="${link}">Confirm the subscription</a></p>
        <p>The link works for 48 hours. If you did not ask for this, do nothing: the address is then deleted.</p>
        ${footer(this.cfg, html`You receive this mail once, to confirm.`)}`,
    };
  }
}

export interface Notification {
  subscription: Subscription;
  requests: AttestationRequest[];
}

/** Tells a subscriber about new attestation requests. */
@Injectable()
export class NotificationMail implements Mailable<Notification> {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly store: SubscriptionStore,
  ) {}

  render({ subscription: s, requests }: Notification) {
    const b = this.cfg.publicBaseUrl;
    const token = this.store.token(s.id, 'unsubscribe');
    const listed = requests.slice(0, MAX_LISTED);
    const [first] = requests;
    return {
      subject: requests.length === 1 ? `${line(first.name)} requests ${line(first.type)}` : `${requests.length} new attestation requests`,
      headers: {
        ...AUTOMATIC,
        // One-click unsubscribe of mail programs (RFC 8058)
        'List-Unsubscribe': `<${b}/x/subscriptions/${s.id}/unsubscribe?token=${token}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      html: html`
        ${listed.map(
          (r) => html`
            <h3><a href="${wrpPage(b, r.wrpId)}">${line(r.name)}</a>${r.newWrp ? ' (new in the register)' : ''}</h3>
            <p>newly requests <strong>${line(r.type, 300)}</strong> (${line(r.format)})${r.status === 'active' ? '' : `. Its registration is ${r.status}`}</p>
            <ul>
              ${r.uses.map((u) => {
                const purpose = (u.purpose.find((p) => p.lang === 'en') ?? u.purpose[0])?.content;
                return html`<li>${purpose ? `${line(purpose, 500)}: ` : ''}${line(u.claims.join(', ') || 'no claims named', 1000)}${u.certificateBacked ? '' : ' (without registration certificate)'}</li>`;
              })}
            </ul>`,
        )}
        ${requests.length > listed.length ? html`<p>and ${requests.length - listed.length} more: <a href="${feedUrl(b, s.filter as AttestationFilter)}">latest requests as a feed</a></p>` : ''}
        ${footer(this.cfg, html`You subscribed to this at ${b}/ui. <a href="${`${b}/ui#/unsubscribe/${s.id}/${token}`}">Unsubscribe</a>`)}`,
    };
  }
}

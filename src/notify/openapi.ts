import { AppConfig } from '../config';
import { SIGNATURE_HEADER } from './message';

const NOT_EN = 'Not part of EN 319 486.';
const tags = ['Extensions (not part of EN 319 486)'];

/** Describes the feed of new attestation requests and, if they are on, the subscriptions. */
export function describeNotifications(doc: Record<string, any>, cfg: AppConfig): void {
  doc.paths['/x/attestation-requests.atom'] = {
    get: {
      tags,
      operationId: 'xAttestationRequests',
      summary: 'Attestation types requested for the first time, as an Atom feed',
      description:
        `${NOT_EN} One entry when a WRP requests an attestation type (vct or doctype, in one format) that it did not request before, newest first, at most 50. ` +
        'Read from the registration certificates and from the list of intended uses of the source register. Renewed certificates and further claims of a type already requested give no entry, ' +
        'nor does what was already in the register at the first sync. Filters are combined with AND, and values are compared exactly.',
      parameters: [
        { name: 'identifier', in: 'query', schema: { type: 'string', maxLength: 500 }, description: 'wrpId or any other identifier of the WRP, for example its trade-register number. It need not be registered yet.' },
        { name: 'credentialMeta', in: 'query', style: 'form', explode: true, schema: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', maxLength: 500 } }, description: 'vct or doctype. Given more than once: any of them.' },
        { name: 'credentialFormat', in: 'query', schema: { type: 'string', maxLength: 100 }, description: 'For example dc+sd-jwt or mso_mdoc.' },
      ],
      responses: {
        '200': { description: 'Atom feed', content: { 'application/atom+xml': { schema: { type: 'string' } } } },
        '400': { description: 'Unknown or invalid parameter' },
      },
    },
  };
  doc.paths['/x/attestation-types'] = {
    get: {
      tags,
      operationId: 'xAttestationTypes',
      summary: 'Attestation types that are requested now',
      description: `${NOT_EN} Each vct or doctype and format with the number of active WRPs that request it, the most requested first.`,
      responses: {
        '200': {
          description: 'The types',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['data'],
                properties: { data: { type: 'array', items: { type: 'object', required: ['format', 'type', 'wrp_count'], properties: { format: { type: 'string' }, type: { type: 'string' }, wrp_count: { type: 'integer' } } } } },
              },
            },
          },
        },
      },
    },
  };
  if (!cfg.notifications) return;

  const s = doc.components.schemas;
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const json = (description: string, schema: Record<string, unknown>) => ({ description, content: { 'application/json': { schema } } });
  s.XAttestationFilter = {
    type: 'object',
    description: 'All members given have to match. At least identifier or credentialMeta is required.',
    additionalProperties: false,
    anyOf: [{ required: ['identifier'] }, { required: ['credentialMeta'] }],
    properties: {
      identifier: { type: 'string', maxLength: 500, description: 'wrpId or any other identifier of the WRP. It need not be registered yet.' },
      credentialMeta: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', maxLength: 500 }, description: 'vct or doctype values, compared exactly: any of them.' },
      credentialFormat: { type: 'string', maxLength: 100 },
    },
  };
  s.XSubscription = {
    type: 'object',
    required: ['id', 'channel', 'filter', 'state', 'created_at'],
    properties: {
      id: { type: 'string', format: 'uuid' },
      channel: { type: 'string', enum: ['webhook', 'email'] },
      filter: ref('XAttestationFilter'),
      state: { type: 'string', enum: ['pending', 'active', 'paused'], description: 'paused: deliveries failed for 7 days. It is deleted 30 days later.' },
      created_at: { type: 'string', format: 'date-time' },
      confirmed_at: { type: 'string', format: 'date-time' },
      last_delivery_at: { type: 'string', format: 'date-time' },
      failure: { type: 'object', properties: { since: { type: 'string', format: 'date-time' }, attempts: { type: 'integer' }, next_at: { type: 'string', format: 'date-time' }, reason: { type: 'string' } } },
      token: { type: 'string', description: 'Only in the answer that creates a webhook: needed to read and delete the subscription. It is not shown again.' },
      wrp_count: { type: 'integer', description: 'Only in the answer that creates a subscription: active WRPs that match the filter today.' },
    },
  };
  s.XNotification = {
    type: 'object',
    description:
      `POSTed to the webhook. The header ${SIGNATURE_HEADER} is a detached JWS (RFC 7515, appendix F) over the exact body, made with the key of the signed statements. ` +
      'Any 2xx status counts as delivered. A message can arrive more than once; the id of a match stays the same.',
    required: ['type', 'subscription_id', 'url', 'sent_at', 'log_id', 'log_epoch'],
    properties: {
      type: { type: 'string', enum: ['verification', 'attestation_requested'] },
      subscription_id: { type: 'string', format: 'uuid' },
      url: { type: 'string', format: 'uri', description: 'The webhook the message is for.' },
      sent_at: { type: 'string', format: 'date-time' },
      log_id: { type: 'string' },
      log_epoch: { type: 'integer' },
      challenge: { type: 'string', description: 'verification only: to be returned, as the whole body or as the member challenge of a JSON object.' },
      filter: ref('XAttestationFilter'),
      matches: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'wrp_id', 'name', 'wrp_status', 'new_wrp', 'credential', 'intended_uses', 'event_id', 'sequence_number', 'published_at', 'links'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            wrp_id: { type: 'string' },
            name: { type: 'string' },
            wrp_status: { type: 'string' },
            new_wrp: { type: 'boolean', description: 'The WRP itself appeared in the same sync.' },
            credential: { type: 'object', properties: { format: { type: 'string' }, type: { type: 'string', description: 'vct or doctype' } } },
            intended_uses: { type: 'array', items: { type: 'object', properties: { intended_use_id: { type: 'string' }, purpose: { type: 'array', items: { type: 'object' } }, claims: { type: 'array', items: { type: 'string' } }, certificate_backed: { type: 'boolean', description: 'A registration certificate names it, not only the list of the source register.' } } } },
            event_id: { type: 'string' },
            sequence_number: { type: 'string' },
            published_at: { type: 'string', format: 'date-time' },
            links: { type: 'object', additionalProperties: { type: 'string' } },
          },
        },
      },
    },
  };
  const id = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
  const auth = { name: 'Authorization', in: 'header', required: true, schema: { type: 'string' }, description: '`Bearer <token>`' };
  const notFound = { description: 'No such subscription, or the token is not valid for it' };
  doc.paths['/x/subscriptions'] = {
    get: {
      tags,
      operationId: 'xSubscriptionOffer',
      summary: 'Channels that are offered',
      description: NOT_EN,
      responses: { '200': json('The channels', { type: 'object', required: ['channels'], properties: { channels: { type: 'array', items: { type: 'string' } }, privacy_notice_url: { type: 'string', format: 'uri' } } }) },
    },
    post: {
      tags,
      operationId: 'xSubscribe',
      summary: 'Subscribe to new attestation requests',
      description:
        `${NOT_EN} Webhook: the URL (https, port 443, a public address) first receives a message of type verification and has to return its challenge within 10 seconds. ` +
        'E-mail: a confirmation mail is sent; without confirmation the address is deleted after 48 hours. The answer does not say whether the address is already subscribed.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['channel', 'filter'],
              additionalProperties: false,
              properties: { channel: { type: 'string', enum: ['webhook', 'email'] }, url: { type: 'string', format: 'uri', maxLength: 2000 }, email: { type: 'string', format: 'email', maxLength: 254 }, filter: ref('XAttestationFilter') },
            },
          },
        },
      },
      responses: {
        '201': json('The webhook is subscribed', ref('XSubscription')),
        '202': json('A confirmation mail is on its way, unless the address is already subscribed', { type: 'object', properties: { state: { type: 'string', const: 'confirmation_sent' }, filter: ref('XAttestationFilter'), wrp_count: { type: 'integer' } } }),
        '400': { description: 'Invalid request' },
        '415': { description: 'Not application/json' },
        '422': { description: 'The webhook did not return the challenge' },
        '429': { description: 'Too many requests' },
        '503': { description: 'No more subscriptions are accepted' },
      },
      callbacks: {
        notification: { '{$request.body#/url}': { post: { requestBody: { content: { 'application/json': { schema: ref('XNotification') } } }, responses: { '2XX': { description: 'Received' } } } } },
      },
    },
  };
  doc.paths['/x/subscriptions/{id}'] = {
    get: { tags, operationId: 'xSubscription', summary: 'State of a webhook subscription', description: NOT_EN, parameters: [id, auth], responses: { '200': json('The subscription', ref('XSubscription')), '404': notFound } },
    delete: { tags, operationId: 'xDeleteSubscription', summary: 'Delete a webhook subscription', description: NOT_EN, parameters: [id, auth], responses: { '204': { description: 'Deleted' }, '404': notFound } },
  };
  doc.paths['/x/subscriptions/{id}/confirm'] = {
    post: { tags, operationId: 'xConfirmSubscription', summary: 'Confirm an e-mail subscription', description: `${NOT_EN} With the token of the confirmation mail.`, parameters: [id, auth], responses: { '200': json('The subscription is active', ref('XSubscription')), '404': notFound } },
  };
  doc.paths['/x/subscriptions/{id}/unsubscribe'] = {
    post: {
      tags,
      operationId: 'xUnsubscribe',
      summary: 'Unsubscribe an e-mail address',
      description: `${NOT_EN} One-click unsubscribe of mail programs (RFC 8058). With the token of the mail, as a parameter or in the header Authorization.`,
      parameters: [id, { name: 'token', in: 'query', schema: { type: 'string' } }],
      responses: { '204': { description: 'Unsubscribed, and the address is deleted' }, '404': notFound },
    },
  };
}

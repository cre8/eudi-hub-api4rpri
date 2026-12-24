import { Controller, Get, Inject, Optional, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import * as fs from 'node:fs';
import * as path from 'node:path';
import YAML from 'yaml';
import { addAnalysis, analysisUrls } from '../analysis/openapi';
import { APP_CONFIG, AppConfig } from '../config';
import { SignerService } from '../crypto/signer.service';
import { describeNotifications } from '../notify/openapi';
import { SubscriptionStore } from '../notify/subscription.store';
import { EventLogService } from '../log/event-log.service';
import { SyncService } from '../sync/sync.service';

const PKG_VERSION = '0.1.0';

/**
 * Instance document (PRO-5.1.2-02, clause B.2): api4rpri.yaml 0.0.6 with
 * servers set to this API base URL and patched where the draft text (which
 * prevails, OVR-B.1-01) differs from the yaml.
 */
export const MIRROR_NOTICE =
  'Unofficial mirror. This service is not run by the registrar or on its behalf. It republishes the public data of the ' +
  'source register. Signed statements, registration records and the event log are made and signed by the mirror: they ' +
  'show what the mirror read from the source and when, not what the registrar decided or when. Publication times are ' +
  'the times of observation by the mirror. The certificates are republished unchanged and can be verified on their own.';

/** What the mirror says about itself in the discovery document (extension member x_mirror). */
export function mirrorInfo(cfg: AppConfig, sync?: { hubSyncedAt?: string | null; lastSuccessAt?: string }): Record<string, unknown> {
  return {
    unofficial: true,
    notice: MIRROR_NOTICE,
    ...(cfg.mirrorOperator ? { operator: cfg.mirrorOperator } : {}),
    source_api: cfg.hubBaseUrl,
    ...(cfg.humanReadableRegistryUrl ? { source_registry_url: cfg.humanReadableRegistryUrl } : {}),
    ...(sync?.hubSyncedAt ? { source_snapshot_at: sync.hubSyncedAt } : {}),
    ...(sync?.lastSuccessAt ? { last_synced_at: sync.lastSuccessAt } : {}),
  };
}

/** Describes the resources and members that are not part of EN 319 486 (paths under /x, members x_*). */
function addExtensions(doc: Record<string, any>): void {
  const s = doc.components.schemas;
  const NOT_EN = 'Not part of EN 319 486.';
  const stateParams = [
    { name: 'as_of_sequence', in: 'query', schema: { type: 'string', pattern: '^[0-9]+$' }, description: 'Register state, as for /wrp.' },
    { name: 'evaluated_at', in: 'query', schema: { type: 'string', format: 'date-time' }, description: 'Register state, as for /wrp.' },
  ];
  const json = (schema: Record<string, unknown>, description: string) => ({
    '200': { description, content: { 'application/json': { schema }, 'application/jwt': { schema: { type: 'string' } } } },
  });
  s.XCertificateVerification = {
    type: 'object',
    description: `${NOT_EN} Check of a certificate against the CA certificates of the source register (/x/source-ca.pem). Covers signatures only; period of validity and revocation are in the certificate status.`,
    required: ['result', 'subjectMatchesWrp'],
    properties: {
      result: { type: 'string', enum: ['verified', 'failed', 'issuer_unknown'], description: 'verified: signed by a CA of the source. failed: a signature is not valid. issuer_unknown: no CA certificate to check against.' },
      reason: { type: 'string' },
      issuer: { type: 'string', description: 'Distinguished name of the issuing CA.' },
      signer: { type: 'string', description: 'Registration certificates: subject of the certificate that signed the JWT.' },
      issuerCertificateFingerprint: { type: 'string' },
      subjectMatchesWrp: { type: 'boolean', description: 'The certificate names the WRP it is published for.' },
    },
  };
  s.XSourceIntendedUse = {
    type: 'object',
    description: `${NOT_EN} An intended use as the source register lists it.`,
    required: ['intendedUseId', 'status', 'purpose', 'requestedCredentials'],
    properties: {
      intendedUseId: { type: 'string' },
      status: { type: 'string' },
      createdAt: { type: 'string', format: 'date-time' },
      revocationDate: { type: 'string', format: 'date-time' },
      purpose: { type: 'array', items: { type: 'object', properties: { lang: { type: 'string' }, content: { type: 'string' } } } },
      privacyPolicy: { type: 'string' },
      requestedCredentials: { type: 'array', items: {} },
      certificateBacked: { type: 'boolean', description: 'A registration certificate for this intended use is published; it is then also in intendedUses.' },
    },
  };
  s.XSourceWrp = {
    type: 'object',
    description: `${NOT_EN} Data of the source register that the WRP data model has no element for.`,
    required: ['id', 'intendedUses', 'providedAttestations'],
    properties: {
      id: { type: 'string', description: 'Identifier of the WRP in the source API.' },
      earliestKnownAt: { type: 'string', format: 'date-time', description: 'Earliest time the source data carries for this WRP (creation of an intended use or provided attestation, start of validity of a certificate). The WRP was registered no later than this; firstRegisteredAt is when this API first saw it.' },
      intendedUses: { type: 'array', items: { $ref: '#/components/schemas/XSourceIntendedUse' }, description: 'All intended uses of the source, also those without a registration certificate.' },
      providedAttestations: { type: 'array', items: { type: 'object', properties: { id: { type: 'string', description: 'Identifier of the attestation in the source API; not in records of earlier versions of this service.' }, format: { type: 'string' }, meta: { type: 'object' }, createdAt: { type: 'string', format: 'date-time' } } } },
      supervisoryAuthority: {
        type: 'object',
        description: 'Supervisory authority that the source names without email, phone or URI. An authority with contact data is in supervisoryAuthority of the WRP.',
        required: ['name'],
        properties: { name: { type: 'string' }, country: { type: 'string' } },
      },
    },
  };
  const { earliestKnownAt: _e, ...recordProperties } = s.XSourceWrp.properties;
  s.XSourceRecord = {
    ...s.XSourceWrp,
    properties: {
      ...recordProperties,
      certificateRevocations: {
        type: 'array',
        description: 'Certificates for which the source gives a revocation date, ordered by fingerprint. In the WRP this is x_source of the certificate.',
        items: {
          type: 'object',
          required: ['fingerprint', 'revokedAt'],
          properties: {
            fingerprint: { $ref: '#/components/schemas/Fingerprint' },
            revokedAt: { type: 'string', format: 'date-time', description: 'Can lie in the future: the revocation is announced and the certificate still valid.' },
            reason: { type: 'string', description: 'Reason as the source gives it, for example affiliationChanged.' },
          },
        },
      },
    },
  };
  const put = (name: string, prop: string, schema: Record<string, unknown>) => {
    if (s[name]?.properties) s[name].properties[prop] = schema;
  };
  put('WalletRelyingParty', 'x_source', { $ref: '#/components/schemas/XSourceWrp' });
  put('RegistrationRecord', 'x_source', { $ref: '#/components/schemas/XSourceRecord' });
  put('Certificate', 'x_verification', { $ref: '#/components/schemas/XCertificateVerification' });
  put('Certificate', 'x_source', {
    type: 'object',
    description: `${NOT_EN} Revocation of this certificate as the source register states it. Whether it is revoked is in status.`,
    required: ['revokedAt'],
    properties: {
      revokedAt: { type: 'string', format: 'date-time', description: 'Can lie in the future: the revocation is announced and not yet in effect.' },
      revocationReason: { type: 'string', description: 'Reason as the source gives it, not mapped to Table 8 (for example affiliationChanged).' },
    },
  });
  put('IntendedUse', 'x_source', {
    type: 'object',
    description: `${NOT_EN} What the source register says about this intended use.`,
    properties: { status: { type: 'string' }, createdAt: { type: 'string', format: 'date-time' }, revocationDate: { type: 'string', format: 'date-time' } },
  });
  put('DiscoveryDocument', 'x_extensions', { type: 'object', description: `${NOT_EN} URLs of the resources under /x and of the page for people.`, additionalProperties: { type: 'string' } });

  const tags = ['Extensions (not part of EN 319 486)'];
  doc.paths['/x/certificates/{id}'] = {
    get: {
      tags,
      operationId: 'xGetCertificate',
      summary: 'Find the WRP, status and events of a certificate',
      description: `${NOT_EN} For a client that has a certificate and not a wrpId.`,
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'Fingerprint of the certificate: as published (`sha-256:<hex>`), the bare hex value, or base64url as in `x5t#S256`. For a registration certificate also its `jti`.' },
        ...stateParams,
      ],
      responses: {
        ...json({
          type: 'object',
          required: ['snapshot', 'data'],
          properties: {
            snapshot: { $ref: '#/components/schemas/Snapshot' },
            data: {
              type: 'object',
              required: ['certificate', 'wrp', 'events'],
              properties: {
                certificate: { $ref: '#/components/schemas/Certificate' },
                wrp: { type: 'object', description: 'wrpId, names, country, status, registryURI and links of the WRP.' },
                intendedUse: { $ref: '#/components/schemas/IntendedUse' },
                events: { type: 'object', properties: { issued: { $ref: '#/components/schemas/Event' }, revoked: { $ref: '#/components/schemas/Event' } } },
              },
            },
          },
        }, 'The certificate in the register state'),
        '404': { description: 'No such certificate in the register state' },
      },
    },
  };
  doc.paths['/x/export'] = {
    get: {
      tags,
      operationId: 'xExport',
      summary: 'Files of a whole register state',
      description: `${NOT_EN} Lists the files of a register state with URL, size and SHA-256. As a signed statement (application/jwt) it vouches for the files.`,
      parameters: stateParams,
      responses: json({
        type: 'object',
        required: ['snapshot', 'files'],
        properties: {
          snapshot: { $ref: '#/components/schemas/Snapshot' },
          files: { type: 'array', items: { type: 'object', required: ['name', 'url', 'media_type', 'records', 'bytes', 'sha256'], properties: { name: { type: 'string' }, description: { type: 'string' }, url: { type: 'string', format: 'uri' }, media_type: { type: 'string' }, records: { type: 'integer' }, bytes: { type: 'integer' }, sha256: { type: 'string' } } } },
        },
      }, 'The files'),
    },
  };
  doc.paths['/x/export/wrp.jsonl'] = {
    get: {
      tags,
      operationId: 'xExportWrps',
      summary: 'Every WRP of a register state as JSON Lines',
      description: `${NOT_EN} One WalletRelyingParty per line, ordered by wrpId. The URL in /x/export names a fixed register state, whose file never changes.`,
      parameters: stateParams,
      responses: { '200': { description: 'JSON Lines', content: { 'application/x-ndjson': { schema: { type: 'string' } } } } },
    },
  };
  doc.paths['/x/events/stream'] = {
    get: {
      tags,
      operationId: 'xEventStream',
      summary: 'New events as they are published (Server-Sent Events)',
      description: `${NOT_EN} Each message has the sequence number as \`id\`, the event type as \`event\` and the event (as in /certificate-events) as \`data\`. Without a starting point only new events are sent. A client that reconnects with \`Last-Event-ID\` receives everything after it.`,
      parameters: [
        { name: 'after_sequence', in: 'query', schema: { type: 'string', pattern: '^[0-9]+$' }, description: 'Send the events after this sequence number first (0: the whole log).' },
        { name: 'Last-Event-ID', in: 'header', schema: { type: 'string' }, description: 'Sequence number of the last event received.' },
      ],
      responses: { '200': { description: 'Event stream', content: { 'text/event-stream': { schema: { type: 'string' } } } }, '503': { description: 'Too many open streams' } },
    },
  };
  doc.paths['/x/feed.atom'] = {
    get: {
      tags,
      operationId: 'xFeed',
      summary: 'The latest 50 events as an Atom feed',
      description: NOT_EN,
      parameters: [{ name: 'wrp_id', in: 'query', schema: { type: 'string' }, description: 'Only the events of this WRP.' }],
      responses: { '200': { description: 'Atom feed', content: { 'application/atom+xml': { schema: { type: 'string' } } } } },
    },
  };
  doc.paths['/health'] = {
    get: {
      tags,
      operationId: 'xHealth',
      summary: 'Whether the register data is still kept up to date',
      description: `${NOT_EN} For an uptime monitor. The service can answer and yet no longer read its source; then this answers 503.`,
      responses: Object.fromEntries(
        [['200', 'The last successful sync is recent enough'], ['503', 'It is older than max_age_seconds, or there was none']].map(([status, description]) => [
          status,
          {
            description,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['status', 'last_success_at', 'last_attempt_at', 'last_error', 'hub_synced_at', 'max_age_seconds'],
                  properties: {
                    status: { type: 'string', enum: ['ok', 'stale'] },
                    last_success_at: { type: ['string', 'null'], format: 'date-time' },
                    last_attempt_at: { type: ['string', 'null'], format: 'date-time' },
                    last_error: { type: ['string', 'null'] },
                    hub_synced_at: { type: ['string', 'null'], format: 'date-time', description: 'Time of the hub data.' },
                    max_age_seconds: { type: 'number' },
                  },
                },
              },
            },
          },
        ]),
      ),
    },
  };
  doc.paths['/x/source-ca.pem'] = {
    get: {
      tags,
      operationId: 'xSourceCa',
      summary: 'CA certificates of the source register',
      description: `${NOT_EN} The CA certificates that x_verification was checked against, as a PEM bundle.`,
      responses: { '200': { description: 'PEM bundle', content: { 'application/x-pem-file': { schema: { type: 'string' } } } } },
    },
  };
}

function instanceDocument(cfg: AppConfig): Record<string, any> {
  const baseUrl = cfg.publicBaseUrl;
  const file = path.join(__dirname, '..', '..', 'assets', 'api4rpri.yaml');
  const doc = YAML.parse(fs.readFileSync(file, 'utf8'));
  doc.servers = [{ url: baseUrl, description: cfg.mirror ? 'Unofficial API4RPRI mirror of the EUDI Hub register' : 'API4RPRI of the EUDI Hub register' }];
  if (cfg.mirror) {
    doc.info.title = `${doc.info.title} (unofficial mirror)`;
    doc.info.description = `**${MIRROR_NOTICE}**\n\n${doc.info.description ?? ''}`;
    doc.components.schemas.DiscoveryDocument.properties.x_mirror = {
      type: 'object',
      description: 'Not part of EN 319 486. Present when the service is an unofficial mirror of the register.',
      required: ['unofficial', 'notice', 'source_api'],
      properties: {
        unofficial: { type: 'boolean', const: true },
        notice: { type: 'string' },
        operator: { type: 'string', description: 'The party that runs the mirror.' },
        source_api: { type: 'string', format: 'uri', description: 'The API the mirror reads.' },
        source_registry_url: { type: 'string', format: 'uri', description: 'Website of the register that is mirrored.' },
        source_snapshot_at: { type: 'string', format: 'date-time', description: 'Time of the source snapshot last applied.' },
        last_synced_at: { type: 'string', format: 'date-time', description: 'Time the mirror last read the source successfully.' },
      },
    };
  }
  doc.info['x-implementation'] = {
    name: 'eudi-hub-api4rpri',
    version: PKG_VERSION,
    source: 'EUDI Hub Transparency API 1.0.0 (https://api.eudi-hub.gov.de/transparency)',
  };
  const s = doc.components.schemas;
  // Clause A.2.13 / API-5.5.2-02: "not_valid_yet" (yaml 0.0.6: "not_yet_valid").
  s.CertificateStatus.enum = ['valid', 'not_valid_yet', 'expired', 'revoked'];
  // Clause A.2.17: the service element is "actsFor" (yaml 0.0.6: "servedWRPServices").
  const sb = s.ServiceBase.properties;
  if (sb.servedWRPServices && !sb.actsFor) {
    sb.actsFor = sb.servedWRPServices;
    delete sb.servedWRPServices;
  }
  addExtensions(doc);
  addAnalysis(doc);
  describeNotifications(doc, cfg);
  // PRO-B.2-04
  for (const ops of Object.values<any>(doc.paths)) for (const op of Object.values<any>(ops)) if (op && typeof op === 'object' && op.responses) op.security = [];
  return doc;
}

@Controller()
export class DiscoveryController {
  private doc?: Record<string, any>;

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly log: EventLogService,
    private readonly signer: SignerService,
    private readonly sync: SyncService,
    @Optional() private readonly subscriptions?: SubscriptionStore,
  ) {}

  /** Discovery document (clause 5.1.3, Table 2). */
  @Get('.well-known/registrar-api')
  discovery(@Res() res: Response): void {
    const b = this.cfg.publicBaseUrl;
    const head = this.log.head;
    const last = head > 0 ? this.log.bySequence(head)!.published_at : new Date(0).toISOString();
    const body: Record<string, unknown> = {
      registrar_id: this.cfg.registrarId,
      country: this.cfg.country,
      api_base_url: b,
      registry_uri: b, // API-5.1.3-03
      openapi_url: `${b}/openapi.yaml`,
      api_documentation_url: `${b}/docs`,
      api_version: PKG_VERSION,
      latest_registry_update: last,
      certificate_event_log_uri: `${b}/certificate-events`,
      certificate_event_log_id: this.log.id.log_id,
      certificate_event_log_epoch: this.log.id.log_epoch,
      certificate_event_log_tree_head_uri: `${b}/logs/public-certificates/tree-head`,
      latest_certificate_event_sequence: String(head),
      register_snapshot_uri: `${b}/snapshot`,
      certificate_authority_uri: `${b}/trust-anchor.pem`,
      jwks_uri: `${b}/.well-known/jwks.json`,
      statement_types: { register_statement: 'register-statement+jwt', registration_record: 'wrp-registration+jwt' },
      supported_event_types: ['certificate_issued', 'certificate_revoked', 'registration_recorded'],
      supported_revocation_reasons: ['cessation_of_operation', 'key_compromise', 'superseded', 'registration_suspended', 'registration_cancelled', 'unspecified'],
      supported_signing_algorithms: ['ES256'],
      supported_event_media_types: ['application/pkix-cert', 'application/jwt'],
      supported_credential_formats: ['dc+sd-jwt', 'mso_mdoc'],
    };
    if (this.cfg.humanReadableRegistryUrl) body.human_readable_registry_url = this.cfg.humanReadableRegistryUrl;
    if (this.cfg.mirror) body.x_mirror = mirrorInfo(this.cfg, this.sync.status());
    // Resources that are not part of EN 319 486.
    body.x_extensions = {
      certificate_lookup_uri: `${b}/x/certificates/{fingerprint_or_jti}`,
      export_uri: `${b}/x/export`,
      event_stream_uri: `${b}/x/events/stream`,
      feed_uri: `${b}/x/feed.atom`,
      attestation_requests_feed_uri: `${b}/x/attestation-requests.atom`,
      attestation_types_uri: `${b}/x/attestation-types`,
      ...(this.cfg.notifications ? { subscriptions_uri: `${b}/x/subscriptions` } : {}),
      source_ca_uri: `${b}/x/source-ca.pem`,
      ui_uri: `${b}/ui`,
      health_uri: `${b}/health`,
      ...analysisUrls(b),
    };
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.status(200).type('application/json').send(JSON.stringify(body));
  }

  @Get('openapi.yaml')
  openapiYaml(@Res() res: Response): void {
    this.doc ??= instanceDocument(this.cfg);
    res.type('application/yaml').send(YAML.stringify(this.doc, { aliasDuplicateObjects: false }));
  }

  @Get('openapi.json')
  openapiJson(@Res() res: Response): void {
    this.doc ??= instanceDocument(this.cfg);
    res.type('application/json').send(JSON.stringify(this.doc));
  }

  /** Human-readable documentation (PRO-5.1.2-04), rendered from the instance document.
   * Redoc is pinned: its "latest" bundle moved to 3.x, which does not run as a plain script.
   */
  @Get('docs')
  docs(@Res() res: Response): void {
    res.type('text/html').send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>API4RPRI – EUDI Hub${this.cfg.mirror ? ' (unofficial mirror)' : ''}</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body>${
      this.cfg.mirror
        ? `<p role="note" style="margin:0;padding:12px 16px;background:#fff3cd;border-bottom:1px solid #e0c36a;font:14px/1.4 system-ui,sans-serif">${MIRROR_NOTICE}</p>`
        : ''
    }<redoc spec-url="openapi.json"></redoc>
<script src="https://cdn.redoc.ly/redoc/v2.5.0/bundles/redoc.standalone.js"></script></body></html>`);
  }

  /** Trust anchor of signed statements and registration records (certificate_authority_uri). */
  @Get('trust-anchor.pem')
  trustAnchor(@Res() res: Response): void {
    res.type('application/x-pem-file').send(this.signer.trustAnchor());
  }

  @Get('.well-known/jwks.json')
  jwks(@Res() res: Response): void {
    res.type('application/jwk-set+json').send(JSON.stringify(this.signer.jwks()));
  }

  /** Operational status of the synchronisation with the hub (not part of EN 319 486). */
  @Get('status')
  status(@Res() res: Response): void {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      log_head_sequence: String(this.log.head),
      mirror: this.cfg.mirror,
      sync: this.sync.status(),
      ...(this.subscriptions ? { subscriptions: this.subscriptions.counts() } : {}),
    });
  }

  /**
   * For an uptime monitor: 503 when the register data is no longer kept up to date, although the
   * service itself answers. Not for the container's health check: a restart would not help.
   */
  @Get('health')
  health(@Res() res: Response): void {
    const { lastSuccessAt, lastAttemptAt, lastError, hubSyncedAt } = this.sync.status();
    const age = Date.now() - Date.parse(lastSuccessAt ?? '');
    const ok = age <= this.cfg.healthMaxSyncAgeMs; // never with NaN: nothing has been read yet
    res.setHeader('Cache-Control', 'no-store');
    res.status(ok ? 200 : 503).json({
      status: ok ? 'ok' : 'stale',
      last_success_at: lastSuccessAt ?? null,
      last_attempt_at: lastAttemptAt ?? null,
      last_error: lastError ?? null,
      hub_synced_at: hubSyncedAt ?? null,
      max_age_seconds: this.cfg.healthMaxSyncAgeMs / 1000,
    });
  }

  /** People are sent to the page, programs to the discovery document. */
  @Get()
  root(@Req() req: Request, @Res() res: Response): void {
    res.setHeader('Vary', 'Accept');
    res.redirect(302, `${req.baseUrl}${req.accepts(['application/json', 'text/html']) === 'text/html' ? '/ui' : '/.well-known/registrar-api'}`);
  }
}


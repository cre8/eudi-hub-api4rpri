import { Controller, Get, Inject, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import * as fs from 'node:fs';
import * as path from 'node:path';
import YAML from 'yaml';
import { APP_CONFIG, AppConfig } from '../config';
import { SignerService } from '../crypto/signer.service';
import { EventLogService } from '../log/event-log.service';
import { SyncService } from '../sync/sync.service';

const PKG_VERSION = '0.1.0';

/**
 * Instance document (PRO-5.1.2-02, clause B.2): api4rpri.yaml 0.0.6 with
 * servers set to this API base URL and patched where the draft text (which
 * prevails, OVR-B.1-01) differs from the yaml.
 */
function instanceDocument(baseUrl: string): Record<string, any> {
  const file = path.join(__dirname, '..', '..', 'assets', 'api4rpri.yaml');
  const doc = YAML.parse(fs.readFileSync(file, 'utf8'));
  doc.servers = [{ url: baseUrl, description: 'API4RPRI mirror of the EUDI Hub register' }];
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
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.status(200).type('application/json').send(JSON.stringify(body));
  }

  @Get('openapi.yaml')
  openapiYaml(@Res() res: Response): void {
    this.doc ??= instanceDocument(this.cfg.publicBaseUrl);
    res.type('application/yaml').send(YAML.stringify(this.doc));
  }

  @Get('openapi.json')
  openapiJson(@Res() res: Response): void {
    this.doc ??= instanceDocument(this.cfg.publicBaseUrl);
    res.type('application/json').send(JSON.stringify(this.doc));
  }

  /** Human-readable documentation (PRO-5.1.2-04), rendered from the instance document. */
  @Get('docs')
  docs(@Res() res: Response): void {
    res.type('text/html').send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>API4RPRI – EUDI Hub mirror</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><redoc spec-url="openapi.json"></redoc>
<script src="https://cdn.redoc.ly/redoc/latest/bundles/redoc.standalone.js"></script></body></html>`);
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
    res.json({ log_head_sequence: String(this.log.head), sync: this.sync.status() });
  }

  @Get()
  root(@Req() req: Request, @Res() res: Response): void {
    res.redirect(302, `${req.baseUrl}/.well-known/registrar-api`);
  }
}


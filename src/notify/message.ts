import { AppConfig } from '../config';
import { SignerService } from '../crypto/signer.service';
import { EventLogService } from '../log/event-log.service';
import { AttestationFilter } from './attestation-filter.dto';
import { AttestationRequest } from './attestation-requests.service';
import { Subscription } from './subscription.store';

export const SIGNATURE_HEADER = 'X-Api4rpri-Signature';
const SIGNATURE_TYPE = 'api4rpri-notification+json';

/** Address of the feed with the same filter. */
export function feedUrl(baseUrl: string, f: AttestationFilter): string {
  const params = new URLSearchParams();
  if (f.identifier !== undefined) params.append('identifier', f.identifier);
  for (const t of f.credentialMeta ?? []) params.append('credentialMeta', t);
  if (f.credentialFormat !== undefined) params.append('credentialFormat', f.credentialFormat);
  return `${baseUrl}/x/attestation-requests.atom${params.size ? `?${params}` : ''}`;
}

export const wrpPage = (baseUrl: string, wrpId: string): string => `${baseUrl}/ui#/wrp/${encodeURIComponent(wrpId)}`;

/** A match as sent to webhooks. */
export function matchJson(cfg: AppConfig, r: AttestationRequest): Record<string, unknown> {
  const b = cfg.publicBaseUrl;
  return {
    id: r.id,
    wrp_id: r.wrpId,
    name: r.name,
    wrp_status: r.status,
    new_wrp: r.newWrp,
    credential: { format: r.format, type: r.type },
    intended_uses: r.uses.map((u) => ({
      ...(u.intendedUseId !== undefined ? { intended_use_id: u.intendedUseId } : {}),
      purpose: u.purpose,
      claims: u.claims,
      certificate_backed: u.certificateBacked,
    })),
    event_id: r.eventId,
    sequence_number: r.sequenceNumber,
    published_at: r.publishedAt,
    links: { wrp: `${b}/wrp/${encodeURIComponent(r.wrpId)}`, event: `${b}/certificate-events/${r.eventId}`, ui: wrpPage(b, r.wrpId) },
  };
}

/**
 * Body and headers of a webhook message. The signature is a JWS over the exact
 * body with the payload left out (RFC 7515, appendix F). The body names the URL
 * it is for, so it cannot be passed on as if it were meant for someone else.
 */
export function webhookMessage(
  cfg: AppConfig,
  signer: SignerService,
  log: EventLogService,
  s: Pick<Subscription, 'id' | 'target'>,
  type: string,
  content: Record<string, unknown>,
): { body: string; headers: Record<string, string> } {
  const now = new Date();
  const payload = {
    type,
    subscription_id: s.id,
    url: s.target,
    sent_at: now.toISOString(),
    ...log.id,
    ...content,
    ...(cfg.mirror ? { x_mirror: { unofficial: true, source_api: cfg.hubBaseUrl } } : {}),
  };
  const [header, body, signature] = signer.signJws(SIGNATURE_TYPE, payload, Math.floor(now.getTime() / 1000)).split('.');
  return { body: Buffer.from(body, 'base64url').toString('utf8'), headers: { [SIGNATURE_HEADER]: `${header}..${signature}` } };
}

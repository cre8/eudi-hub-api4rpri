import type { AppConfig } from '../config';
import type { AttestationFilter } from '../notify/attestation-filter.dto';

/**
 * Addresses for people. With a monitor they are on its host name, without one on that of the service.
 * What software uses (the API4RPRI, the one-click unsubscribe of mail programs) is always on that of the service.
 */

/** The feed of new attestation requests with this filter. */
export function feedUrl(cfg: AppConfig, f: AttestationFilter = {}): string {
  const params = new URLSearchParams();
  if (f.identifier !== undefined) params.append('identifier', f.identifier);
  for (const t of f.credentialMeta ?? []) params.append('credentialMeta', t);
  if (f.credentialFormat !== undefined) params.append('credentialFormat', f.credentialFormat);
  return `${analysis(cfg)}/attestation-requests.atom${params.size ? `?${params}` : ''}`;
}

export const searchCsvUrl = (cfg: AppConfig): string => `${analysis(cfg)}/search.csv`;

/** Where the resources of the analysis are for the pages. */
const analysis = (cfg: AppConfig): string => (cfg.monitor ? `${cfg.monitor.baseUrl}/api` : `${cfg.publicBaseUrl}/x`);

export const homePage = (cfg: AppConfig): string => (cfg.monitor ? `${cfg.monitor.baseUrl}/` : `${cfg.publicBaseUrl}/ui`);

/** The page of a WRP. The monitor knows it by its id in the source API, which records of earlier versions do not have. */
export const wrpPage = (cfg: AppConfig, wrpId: string, sourceId?: string): string =>
  cfg.monitor && sourceId ? `${cfg.monitor.baseUrl}/#/rp/${encodeURIComponent(sourceId)}` : `${cfg.publicBaseUrl}/ui#/wrp/${encodeURIComponent(wrpId)}`;

/** The form to subscribe; takes `identifier` and `type` (repeatable) as parameters. */
export const subscribePage = (cfg: AppConfig): string => (cfg.monitor ? `${cfg.monitor.baseUrl}/#/notify` : `${cfg.publicBaseUrl}/ui#/subscribe`);

/** The page of the monitor, or the notice that the operator has somewhere else. */
export const privacyNoticeUrl = (cfg: AppConfig): string | null =>
  cfg.monitor?.privacy ? `${cfg.monitor.baseUrl}/#/privacy` : (cfg.notifications?.privacyNoticeUrl ?? null);

/** The pages that the links in mails lead to. */
export const mailLinkPage = (cfg: AppConfig, purpose: 'confirm' | 'unsubscribe', id: string, token: string): string =>
  cfg.monitor ? `${cfg.monitor.baseUrl}/#/${purpose}/${id}?token=${encodeURIComponent(token)}` : `${cfg.publicBaseUrl}/ui#/${purpose}/${id}/${token}`;

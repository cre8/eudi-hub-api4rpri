import * as path from 'node:path';
import type { PrivacyNotice } from './analysis/contract';

/** How mails are sent: by an SMTP server, or by the REST API of Cloudflare. */
export type MailWay = { smtpUrl: string } | { cloudflare: { accountId: string; apiToken: string } };

/** Webhook and e-mail notifications (docs/proposals/notifications.md). */
export interface NotificationsConfig {
  /** Directory for the subscriptions. Holds personal data: not DATA_DIR, which is backed up. */
  dataDir: string;
  maxSubscriptions: number;
  /** E-mail is offered only if this is set. */
  mail?: { by: MailWay; from: string; privacyNoticeUrl: string };
  /** Shown where people subscribe. */
  privacyNoticeUrl?: string;
}

/** The EUDI Hub Monitor (monitor/), served on a host name of its own. */
export interface MonitorConfig {
  /** Without a slash at the end. */
  baseUrl: string;
  hostname: string;
  /** The built site. */
  dir: string;
  /** Undefined: the site has no privacy notice of its own. */
  privacy?: PrivacyNotice;
}

/** Runtime configuration, read once from the environment. */
export interface AppConfig {
  /** Port the HTTP server listens on. */
  port: number;
  /**
   * API base URL of this API4RPRI instance (API-5.1.1-03). It is also the
   * register identifier (registry_uri, API-5.1.3-03), the iss of signed
   * statements and registryURI of registration records.
   */
  publicBaseUrl: string;
  /** Base URL of the EUDI Hub Transparency API (without /v1/...). */
  hubBaseUrl: string;
  /** How often the hub is polled. The hub publishes a new snapshot about every two hours. */
  syncIntervalMs: number;
  /** /health fails when the last successful sync is older than this. */
  healthMaxSyncAgeMs: number;
  /** Directory for the event log, log identity and signing keys. */
  dataDir: string;
  /** registrar_id of the discovery document. */
  registrarId: string;
  /** Member State of the register (discovery document). */
  country: string;
  /** serviceIdentifier given to the single service built per WRP. */
  defaultServiceIdentifier: string;
  /** URL of the national website (human_readable_registry_url). */
  humanReadableRegistryUrl?: string;
  /**
   * The service is an unofficial mirror: it is not run by the registrar or on
   * its behalf. Shown in the discovery document, the documentation and the
   * signed statements. Off only with OPERATED_FOR_REGISTRAR=true.
   */
  mirror: boolean;
  /** Name of the party that runs the mirror (shown in the discovery document). */
  mirrorOperator?: string;
  /** A WRP is recorded as cancelled after it was absent from this many hub snapshots in a row ... */
  cancelAfterSnapshots: number;
  /** ... and for at least this many hours: how often the hub publishes snapshots is up to the hub. */
  cancelAfterHours: number;
  /** A snapshot is refused when more than this share (percent, but at least one WRP) of the registered WRPs is newly absent from it. */
  maxMissingPercent: number;
  /** Where the source register publishes its CA certificates (PEM or DER). */
  sourceCaUrls: string[];
  /** Optional PEM bundle with CA certificates of the source register. */
  sourceCaPath?: string;
  /**
   * JSON file with changes of the register seen before the event log began (see
   * assets/earlier-changes.json), added to the analysis under /x.
   */
  earlierChangesPath?: string;
  /** Optional externally issued signing material (PEM files). */
  signingKeyPath?: string;
  signingChainPath?: string;
  trustAnchorPath?: string;
  /** Undefined: subscriptions are off, and the service is read-only. */
  notifications?: NotificationsConfig;
  /** Undefined: the service has no site. */
  monitor?: MonitorConfig;
  /** Settings that are wrong or missing, and what is left out because of them. Logged at the start: the register runs without. */
  problems: string[];
}

const HUB_URL = 'https://api.eudi-hub.gov.de/transparency';

function trimSlash(u: string): string {
  return u.replace(/\/+$/, '');
}

const mailWanted = (env: NodeJS.ProcessEnv): boolean => !!(env.SMTP_URL || env.CLOUDFLARE_ACCOUNT_ID?.trim() || env.CLOUDFLARE_API_TOKEN?.trim());

/** Throws without the values: they have a password or a token in them. */
function loadMailWay(env: NodeJS.ProcessEnv): MailWay {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const apiToken = env.CLOUDFLARE_API_TOKEN?.trim();
  if (accountId || apiToken) {
    if (!accountId || !apiToken) throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN need each other');
    if (!/^[0-9a-f]{32}$/i.test(accountId)) throw new Error('CLOUDFLARE_ACCOUNT_ID must be the 32 characters (0-9, a-f) of the account ID, without quotes');
    if (!/^[\w.~+/=-]+$/.test(apiToken)) throw new Error('CLOUDFLARE_API_TOKEN must be the token as Cloudflare shows it, without quotes and not percent-encoded');
    return { cloudflare: { accountId, apiToken } };
  }
  const url = URL.canParse(env.SMTP_URL!) ? new URL(env.SMTP_URL!) : undefined;
  if (!url?.hostname || !/^smtps?:$/.test(url.protocol)) {
    throw new Error('SMTP_URL must be smtp://user:password@host:587 or smtps://…:465, without quotes, and with special characters in user and password percent-encoded');
  }
  return { smtpUrl: env.SMTP_URL! };
}

/** The notice must not say anything that the operator has not said: when something is missing there is no notice, never a default. */
function loadPrivacy(env: NodeJS.ProcessEnv): PrivacyNotice | undefined {
  const names = Object.keys(env).filter((n) => /^PRIVACY_(?!NOTICE_URL$)/.test(n) && env[n]?.trim());
  if (!names.length) return undefined;
  const get = (name: string): string | null => env[name]?.trim() || null;
  const required = ['PRIVACY_OPERATOR', 'PRIVACY_ADDRESS', 'PRIVACY_EMAIL', 'PRIVACY_HOSTING', 'PRIVACY_TRANSFER', 'PRIVACY_LOG_DAYS', 'PRIVACY_ACCESS_LOG_DAYS'];
  if (mailWanted(env) || get('PRIVACY_MAIL_PROVIDER') || get('PRIVACY_MAIL_LOG_DAYS')) required.push('PRIVACY_MAIL_PROVIDER', 'PRIVACY_MAIL_LOG_DAYS');
  const none = get('PRIVACY_TRANSFER') === 'none';
  if (get('PRIVACY_TRANSFER') && !none) required.push('PRIVACY_TRANSFER_DE');
  const missing = required.filter((n) => !get(n));
  if (missing.length) throw new Error(`it also needs ${missing.join(', ')}`);
  if (!env.MONITOR_URL) throw new Error('it is a page of the monitor and needs MONITOR_URL');
  if (!/^[^\s@]+@[^\s@]+$/.test(get('PRIVACY_EMAIL')!)) throw new Error('PRIVACY_EMAIL must be an e-mail address');
  const days = (name: string, min: number): number => {
    const v = Number(get(name));
    if (!Number.isInteger(v) || v < min || v > 3650) throw new Error(`${name} must be an integer from ${min} to 3650`);
    return v;
  };
  return {
    operator: get('PRIVACY_OPERATOR')!,
    address: get('PRIVACY_ADDRESS')!,
    email: get('PRIVACY_EMAIL')!,
    officer: get('PRIVACY_OFFICER'),
    authority: get('PRIVACY_AUTHORITY'),
    hosting: get('PRIVACY_HOSTING') === 'own' ? null : get('PRIVACY_HOSTING'),
    mail: get('PRIVACY_MAIL_PROVIDER') ? { provider: get('PRIVACY_MAIL_PROVIDER')!, logDays: days('PRIVACY_MAIL_LOG_DAYS', 1) } : null,
    transfer: none ? null : { en: get('PRIVACY_TRANSFER')!, de: get('PRIVACY_TRANSFER_DE')! },
    logDays: days('PRIVACY_LOG_DAYS', 1),
    accessLogDays: days('PRIVACY_ACCESS_LOG_DAYS', 0) || null,
  };
}

function loadNotifications(env: NodeJS.ProcessEnv, dataDir: string, maxSubscriptions: number, monitor: MonitorConfig | undefined, problems: string[]): NotificationsConfig | undefined {
  if (env.NOTIFICATIONS_ENABLED !== 'true') return undefined;
  const dir = path.resolve(env.NOTIFY_DATA_DIR || 'notify');
  if (dir === dataDir || dir.startsWith(dataDir + path.sep)) {
    throw new Error('NOTIFY_DATA_DIR must not be in DATA_DIR: DATA_DIR is backed up, and subscriptions hold personal data');
  }
  const privacyNoticeUrl = monitor?.privacy ? `${monitor.baseUrl}/#/privacy` : env.PRIVACY_NOTICE_URL || undefined;
  if (privacyNoticeUrl && !/^https?:\/\//.test(privacyNoticeUrl)) throw new Error('PRIVACY_NOTICE_URL must be an http(s) URL');
  let mail: NotificationsConfig['mail'];
  if (mailWanted(env)) {
    let by: MailWay | undefined;
    try {
      by = loadMailWay(env);
    } catch (err) {
      problems.push(`E-mail is not offered: ${(err as Error).message}`);
    }
    const fromOk = /^(?:[^<>"]*<[^\s<>@"]+@[^\s<>@"]+>|[^\s<>@"]+@[^\s<>@"]+)$/.test(env.MAIL_FROM ?? '');
    if (by && fromOk && privacyNoticeUrl) mail = { by, from: env.MAIL_FROM!, privacyNoticeUrl };
    if (!fromOk) problems.push('E-mail is not offered: it needs MAIL_FROM, an address or "Name <address>" (without the quotes)');
    if (!privacyNoticeUrl) problems.push('E-mail is not offered: it needs a privacy notice, PRIVACY_OPERATOR and the others for the page of the monitor or PRIVACY_NOTICE_URL');
  }
  return { dataDir: dir, maxSubscriptions, mail, privacyNoticeUrl };
}

function loadMonitor(env: NodeJS.ProcessEnv, publicBaseUrl: string, problems: string[]): MonitorConfig | undefined {
  let privacy: PrivacyNotice | undefined;
  try {
    privacy = loadPrivacy(env);
  } catch (err) {
    problems.push(`The page with the privacy notice is left out: ${(err as Error).message}`);
  }
  if (!env.MONITOR_URL) return undefined;
  const url = URL.canParse(env.MONITOR_URL) ? new URL(env.MONITOR_URL) : undefined;
  if (!url || !/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search || url.hash) throw new Error('MONITOR_URL must be an http(s) URL without a path');
  // The host name alone tells the site from the API.
  if (url.hostname === new URL(publicBaseUrl).hostname) throw new Error('MONITOR_URL must have another host name than PUBLIC_BASE_URL');
  return { baseUrl: url.origin, hostname: url.hostname, dir: path.join(__dirname, '..', 'monitor', 'dist'), ...(privacy ? { privacy } : {}) };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = Number(env.PORT ?? 3000);
  const mirror = env.OPERATED_FOR_REGISTRAR !== 'true';
  const int = (name: string, dflt: number, min: number, max: number): number => {
    const v = env[name] === undefined || env[name] === '' ? dflt : Number(env[name]);
    if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${name} must be an integer from ${min} to ${max}`);
    return v;
  };
  const hubBaseUrl = trimSlash(env.HUB_BASE_URL ?? HUB_URL);
  const dataDir = path.resolve(env.DATA_DIR ?? 'data');
  const syncIntervalMs = Number(env.SYNC_INTERVAL_MS ?? 60 * 60 * 1000);
  const publicBaseUrl = trimSlash(env.PUBLIC_BASE_URL ?? `http://localhost:${port}`);
  const problems: string[] = [];
  const monitor = loadMonitor(env, publicBaseUrl, problems);
  return {
    port,
    publicBaseUrl,
    hubBaseUrl,
    syncIntervalMs,
    // One or two failed syncs are no alarm, whatever the interval is.
    healthMaxSyncAgeMs: Math.max(int('HEALTH_MAX_SYNC_AGE_HOURS', 6, 1, 8760) * 3_600_000, 3 * syncIntervalMs),
    dataDir,
    registrarId: env.REGISTRAR_ID ?? (mirror ? 'DE-EUDI-HUB-MIRROR' : 'DE-EUDI-HUB'),
    country: env.REGISTER_COUNTRY ?? 'DE',
    defaultServiceIdentifier: env.DEFAULT_SERVICE_IDENTIFIER ?? 'default',
    humanReadableRegistryUrl: env.HUMAN_READABLE_REGISTRY_URL ?? 'https://eudi-hub.gov.de',
    mirror,
    mirrorOperator: env.MIRROR_OPERATOR || undefined,
    cancelAfterSnapshots: int('CANCEL_AFTER_SNAPSHOTS', 3, 1, 1000),
    cancelAfterHours: int('CANCEL_AFTER_HOURS', 48, 0, 8760),
    maxMissingPercent: int('MAX_MISSING_PERCENT', 10, 0, 100),
    sourceCaUrls: (
      env.SOURCE_CA_URLS ??
      'https://eudi-hub.gov.de/trust/root.pem,https://eudi-hub.gov.de/trust/access-certificates.pem,https://eudi-hub.gov.de/trust/registration-certificates.pem'
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    sourceCaPath: env.SOURCE_CA_PATH || undefined,
    // The asset is about the real register; a log of another hub has another history.
    earlierChangesPath: (env.EARLIER_CHANGES_PATH ?? (hubBaseUrl === HUB_URL ? path.join(__dirname, '..', 'assets', 'earlier-changes.json') : '')) || undefined,
    signingKeyPath: env.SIGNING_KEY_PATH || undefined,
    signingChainPath: env.SIGNING_CHAIN_PATH || undefined,
    trustAnchorPath: env.TRUST_ANCHOR_PATH || undefined,
    notifications: loadNotifications(env, dataDir, int('MAX_SUBSCRIPTIONS', 1000, 1, 100_000), monitor, problems),
    monitor,
    problems,
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');

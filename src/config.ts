import * as path from 'node:path';

/** Webhook and e-mail notifications (docs/proposals/notifications.md). */
export interface NotificationsConfig {
  /** Directory for the subscriptions. Holds personal data: not DATA_DIR, which is backed up. */
  dataDir: string;
  maxSubscriptions: number;
  /** E-mail is offered only if this is set. */
  mail?: { smtpUrl: string; from: string; privacyNoticeUrl: string };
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
}

const HUB_URL = 'https://api.eudi-hub.gov.de/transparency';

function trimSlash(u: string): string {
  return u.replace(/\/+$/, '');
}

function loadNotifications(env: NodeJS.ProcessEnv, dataDir: string, maxSubscriptions: number): NotificationsConfig | undefined {
  if (env.NOTIFICATIONS_ENABLED !== 'true') return undefined;
  const dir = path.resolve(env.NOTIFY_DATA_DIR || 'notify');
  if (dir === dataDir || dir.startsWith(dataDir + path.sep)) {
    throw new Error('NOTIFY_DATA_DIR must not be in DATA_DIR: DATA_DIR is backed up, and subscriptions hold personal data');
  }
  const privacyNoticeUrl = env.PRIVACY_NOTICE_URL || undefined;
  if (privacyNoticeUrl && !/^https?:\/\//.test(privacyNoticeUrl)) throw new Error('PRIVACY_NOTICE_URL must be an http(s) URL');
  let mail: NotificationsConfig['mail'];
  if (env.SMTP_URL) {
    if (!env.MAIL_FROM) throw new Error('MAIL_FROM is required with SMTP_URL');
    if (!privacyNoticeUrl) throw new Error('PRIVACY_NOTICE_URL is required with SMTP_URL');
    mail = { smtpUrl: env.SMTP_URL, from: env.MAIL_FROM, privacyNoticeUrl };
  }
  return { dataDir: dir, maxSubscriptions, mail, privacyNoticeUrl };
}

function loadMonitor(env: NodeJS.ProcessEnv, publicBaseUrl: string): MonitorConfig | undefined {
  if (!env.MONITOR_URL) return undefined;
  const url = URL.canParse(env.MONITOR_URL) ? new URL(env.MONITOR_URL) : undefined;
  if (!url || !/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search || url.hash) throw new Error('MONITOR_URL must be an http(s) URL without a path');
  // The host name alone tells the site from the API.
  if (url.hostname === new URL(publicBaseUrl).hostname) throw new Error('MONITOR_URL must have another host name than PUBLIC_BASE_URL');
  return { baseUrl: url.origin, hostname: url.hostname, dir: path.join(__dirname, '..', 'monitor', 'dist') };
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
    notifications: loadNotifications(env, dataDir, int('MAX_SUBSCRIPTIONS', 1000, 1, 100_000)),
    monitor: loadMonitor(env, publicBaseUrl),
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');

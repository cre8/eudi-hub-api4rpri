import * as path from 'node:path';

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
  /** How often the hub is polled. The hub publishes several snapshots a day. */
  syncIntervalMs: number;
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
  /** ... and for at least this many hours. */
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
}

const HUB_URL = 'https://api.eudi-hub.gov.de/transparency';

function trimSlash(u: string): string {
  return u.replace(/\/+$/, '');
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
  return {
    port,
    publicBaseUrl: trimSlash(env.PUBLIC_BASE_URL ?? `http://localhost:${port}`),
    hubBaseUrl,
    syncIntervalMs: Number(env.SYNC_INTERVAL_MS ?? 60 * 60 * 1000),
    dataDir: path.resolve(env.DATA_DIR ?? 'data'),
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
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');

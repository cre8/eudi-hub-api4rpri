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
  /** How often the hub is polled. The hub itself updates once a day. */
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
  /** Optional externally issued signing material (PEM files). */
  signingKeyPath?: string;
  signingChainPath?: string;
  trustAnchorPath?: string;
}

function trimSlash(u: string): string {
  return u.replace(/\/+$/, '');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = Number(env.PORT ?? 3000);
  return {
    port,
    publicBaseUrl: trimSlash(env.PUBLIC_BASE_URL ?? `http://localhost:${port}`),
    hubBaseUrl: trimSlash(env.HUB_BASE_URL ?? 'https://api.eudi-hub.gov.de/transparency'),
    syncIntervalMs: Number(env.SYNC_INTERVAL_MS ?? 60 * 60 * 1000),
    dataDir: path.resolve(env.DATA_DIR ?? 'data'),
    registrarId: env.REGISTRAR_ID ?? 'DE-EUDI-HUB',
    country: env.REGISTER_COUNTRY ?? 'DE',
    defaultServiceIdentifier: env.DEFAULT_SERVICE_IDENTIFIER ?? 'default',
    humanReadableRegistryUrl: env.HUMAN_READABLE_REGISTRY_URL ?? 'https://eudi-hub.gov.de',
    signingKeyPath: env.SIGNING_KEY_PATH || undefined,
    signingChainPath: env.SIGNING_CHAIN_PATH || undefined,
    trustAnchorPath: env.TRUST_ANCHOR_PATH || undefined,
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');

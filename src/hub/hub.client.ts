import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config';

/* Types of the EUDI Hub Transparency API 1.0.0 (only what is used here). */

export interface HubLocalizedValue {
  lang: string;
  value: string;
}

export interface HubCertificate {
  certificateType: 'registration_certificate' | 'access_certificate';
  status: string;
  validFrom: string;
  validUntil: string;
  revokedAt?: string;
  revocationReason?: string;
  intendedUseId?: string | null;
  tokenId?: string;
  certificate: { mediaType: string; encoded: string };
}

export interface HubWrp {
  id: string;
  displayName: string;
  legalNames: string[];
  country: string;
  identifiers: Array<{ typeUri: string; value: string }>;
  infoUris: string[];
  contact: { supportUris: string[]; emails: string[]; phones: string[] };
  serviceDescriptions: HubLocalizedValue[];
  entitlements: string[];
  isPublicSectorBody: boolean;
  supervisoryAuthority: {
    legalNames: string[];
    country: string;
    email: string | null;
    phone: string | null;
    uri: string | null;
  } | null;
  status: string;
  providedAttestations: Array<{ id: string; createdAt: string; format: string; meta: Record<string, unknown> }>;
  intendedUses: Array<{
    intendedUseId: string;
    status: string;
    purpose: HubLocalizedValue[];
    privacyPolicy: string | null;
    createdAt: string;
    revocationDate: string | null;
    requestedCredentials: unknown[];
  }>;
  certificates: HubCertificate[];
}

export interface HubSnapshot {
  syncedAt: string | null;
  etag?: string;
  wrps: HubWrp[];
}

const PAGE_SIZE = 100; // maximum of the hub

@Injectable()
export class HubClient {
  private readonly log = new Logger(HubClient.name);

  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  /**
   * Reads the complete list. Returns null if the first page is unchanged
   * (ETag), so that an unchanged register costs one conditional request.
   */
  async fetchAll(previousEtag?: string, restarts = 0): Promise<HubSnapshot | null> {
    const wrps: HubWrp[] = [];
    let offset = 0;
    let syncedAt: string | null = null;
    let etag: string | undefined;
    let total = 0;
    for (;;) {
      const url = `${this.cfg.hubBaseUrl}/v1/wallet-relying-parties?limit=${PAGE_SIZE}&offset=${offset}`;
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (offset === 0 && previousEtag) headers['If-None-Match'] = previousEtag;
      const res = await this.get(url, headers);
      if (res.status === 304) return null;
      if (!res.ok) throw new Error(`Hub answered ${res.status} for ${url}`);
      const body = (await res.json()) as {
        snapshot: { syncedAt: string | null };
        data: HubWrp[];
        pagination: { offset: number; limit: number; total: number };
      };
      if (!Array.isArray(body?.data) || !Number.isInteger(body?.pagination?.total)) {
        throw new Error(`Hub answer for ${url} is not a list page`);
      }
      if (offset === 0) {
        syncedAt = body.snapshot?.syncedAt ?? null;
        etag = res.headers.get('etag') ?? undefined;
        total = body.pagination.total;
      } else if ((body.snapshot?.syncedAt ?? null) !== syncedAt || body.pagination.total !== total) {
        // The hub published a new snapshot while we were paging: start again.
        if (restarts >= 3) throw new Error('Hub snapshot kept changing during paging');
        this.log.warn('Hub snapshot changed during paging; restarting');
        return this.fetchAll(undefined, restarts + 1);
      }
      wrps.push(...body.data);
      offset += body.data.length;
      if (body.data.length === 0 || offset >= total) break;
    }
    // A cut-off list would look like WRPs leaving the register: take complete snapshots only.
    if (wrps.length !== total) throw new Error(`Hub snapshot incomplete: ${wrps.length} of ${total} WRPs received`);
    return { syncedAt, etag, wrps };
  }

  /** GET with a simple retry on 429 and 5xx. */
  private async get(url: string, headers: Record<string, string>, attempt = 0): Promise<Response> {
    const res = await fetch(url, { headers });
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      const wait = Number(res.headers.get('retry-after') ?? 0) * 1000 || 2000 * 2 ** attempt;
      this.log.warn(`Hub answered ${res.status}; retrying in ${wait} ms`);
      await new Promise((r) => setTimeout(r, wait));
      return this.get(url, headers, attempt + 1);
    }
    return res;
  }
}

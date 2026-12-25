import { Controller, Get, Header, Inject, Query } from '@nestjs/common';
import { renderAtom } from '../common/atom';
import { cmpUtf8 } from '../common/util';
import { APP_CONFIG, AppConfig } from '../config';
import { EventLogService } from '../log/event-log.service';
import { feedUrl, homePage, wrpPage } from '../monitor/links';
import { AttestationFilter, filterPipe, matchesFilter } from './attestation-filter.dto';
import { AttestationRequest, AttestationRequestsService } from './attestation-requests.service';

const FEED_ENTRIES = 50;

function describe(r: AttestationRequest): string {
  const uses = r.uses.map((u) => {
    const purpose = (u.purpose.find((p) => p.lang === 'en') ?? u.purpose[0])?.content;
    return (
      `${purpose ? `"${purpose}"` : u.intendedUseId ?? 'no intended use named'}: ${u.claims.join(', ') || 'no claims named'}` +
      (u.certificateBacked ? '' : ' (without registration certificate at that time)')
    );
  });
  return `${r.newWrp ? 'New relying party' : 'Relying party'} ${r.name} (${r.wrpId}, ${r.status}) requests ${r.type} (${r.format}) for the first time. ${uses.join('. ')}`;
}

/** Attestation types that relying parties request for the first time. Not part of EN 319 486. */
@Controller('x')
export class AttestationRequestsController {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly log: EventLogService,
    private readonly requests: AttestationRequestsService,
  ) {}

  /** The attestation types that are requested now, the most requested first. */
  @Get('attestation-types')
  @Header('Cache-Control', 'public, max-age=300')
  types(): { data: Array<{ format: string; type: string; wrp_count: number }> } {
    const counts = new Map<string, { format: string; type: string; wrp_count: number }>();
    for (const r of this.requests.current()) {
      const key = JSON.stringify([r.format, r.type]);
      const c = counts.get(key) ?? { format: r.format, type: r.type, wrp_count: 0 };
      c.wrp_count++;
      counts.set(key, c);
    }
    return { data: [...counts.values()].sort((a, b) => b.wrp_count - a.wrp_count || cmpUtf8(a.type, b.type) || cmpUtf8(a.format, b.format)) };
  }

  /** The latest requests, newest first, for feed readers. */
  @Get('attestation-requests.atom')
  @Header('Content-Type', 'application/atom+xml; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=300')
  feed(@Query(filterPipe) f: AttestationFilter): string {
    const b = this.cfg.publicBaseUrl;
    const self = feedUrl(this.cfg, f);
    const query = self.split('?')[1];
    const scope = [
      f.credentialMeta ? `of ${f.credentialMeta.join(', ')}` : '',
      f.credentialFormat ? `in ${f.credentialFormat}` : '',
      f.identifier !== undefined ? `by ${f.identifier}` : '',
    ].filter(Boolean);
    return renderAtom({
      title: ['New attestation requests', ...scope].join(' ') + (this.cfg.mirror ? ' (unofficial mirror)' : ''),
      id: `urn:uuid:${this.log.id.log_id}:attestation-requests${query ? `:${query}` : ''}`,
      self,
      html: homePage(this.cfg),
      author: this.cfg.mirrorOperator ?? this.cfg.registrarId,
      entries: this.requests
        .all()
        .filter((r) => matchesFilter(r, f))
        .slice(-FEED_ENTRIES)
        .reverse()
        .map((r) => ({
          title: `${r.name} requests ${r.type}`,
          id: `urn:uuid:${r.id}`,
          updated: r.publishedAt,
          html: wrpPage(this.cfg, r.wrpId, r.sourceId),
          json: `${b}/certificate-events/${r.eventId}`,
          summary: describe(r),
        })),
    });
  }
}

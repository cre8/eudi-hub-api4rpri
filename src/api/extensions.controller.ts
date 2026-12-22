import { BeforeApplicationShutdown, Controller, Get, Inject, Param, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { APP_CONFIG, AppConfig } from '../config';
import { ApiError } from '../common/api-error';
import { Certificate, LogEvent, WalletRelyingParty } from '../common/types';
import { sha256Hex } from '../common/util';
import { SourceTrustService } from '../hub/source-trust.service';
import { EventLogService } from '../log/event-log.service';
import { RegisterService, ResolvedState } from '../register/register.service';
import { Query } from './query';
import { ResponderService } from './responder.service';

/** Open event streams at the same time. */
const MAX_STREAMS = 200;
const HEARTBEAT_MS = 25_000;
const FEED_ENTRIES = 50;

const xml = (s: string): string => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Fingerprint for a certificate identifier given as fingerprint, bare hex, or base64url SHA-256 (x5t#S256). */
function asFingerprint(id: string): string | undefined {
  const hex = /^(?:sha-256:)?([0-9a-fA-F]{64})$/.exec(id)?.[1];
  if (hex) return `sha-256:${hex.toLowerCase()}`;
  if (/^[A-Za-z0-9_-]{43}$/.test(id)) return `sha-256:${Buffer.from(id, 'base64url').toString('hex')}`;
  return undefined;
}

/**
 * Resources that are not part of EN 319 486, all under /x: lookup by
 * certificate, download of a whole register state, event stream, Atom feed,
 * the CA certificates of the source, and the page for people (/ui).
 */
@Controller()
export class ExtensionsController implements BeforeApplicationShutdown {
  private streams = new Set<Response>();
  private exportCache?: { key: string; body: Buffer; sha256: string; records: number };
  private ui?: string;

  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly log: EventLogService,
    private readonly reg: RegisterService,
    private readonly trust: SourceTrustService,
    private readonly out: ResponderService,
  ) {
    this.log.onAppend(() => this.push());
  }

  beforeApplicationShutdown(): void {
    for (const res of this.streams) res.end();
    this.streams.clear();
  }

  /* ---------- lookup by certificate ---------- */

  /**
   * The WRP, status and events of a certificate, found by its fingerprint
   * (as published, bare hex, or base64url as in x5t#S256) or, for a
   * registration certificate, by its jti.
   */
  @Get('x/certificates/:id')
  certificate(@Param('id') id: string, @Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const r = this.reg.resolve(q, '');
    const fp = asFingerprint(id);
    let hit: { w: WalletRelyingParty; c: Certificate } | undefined;
    for (const w of r.state.wrps) {
      const c = w.certificates.find((x) => (fp ? x.certificateFingerprint === fp : x.tokenId === id));
      if (c) {
        hit = { w, c };
        break;
      }
    }
    if (!hit) throw new ApiError(404, `No certificate ${id}`);
    const { w, c } = hit;
    const events: Record<string, LogEvent | undefined> = { issued: this.log.byEventId(c.issuedEventId) };
    if (c.revokedEventId) events.revoked = this.log.byEventId(c.revokedEventId);
    const intendedUse = c.intendedUseIdentifier ? w.intendedUses.find((u) => u.intendedUseIdentifier === c.intendedUseIdentifier) : undefined;
    this.out.send(req, res, 'x_certificate', {
      snapshot: r.snapshot,
      data: {
        certificate: c,
        wrp: {
          wrpId: w.wrpId,
          ...(w.tradeName ? { tradeName: w.tradeName } : {}),
          ...(w.legalPerson ? { legalPerson: w.legalPerson } : {}),
          ...(w.naturalPerson ? { naturalPerson: w.naturalPerson } : {}),
          country: w.country,
          status: w.status,
          registryURI: w.registryURI,
          links: w.links,
        },
        ...(intendedUse ? { intendedUse } : {}),
        events,
      },
    }, { fixed: r.fixed, maxAge: r.maxAge });
  }

  /* ---------- download of a register state ---------- */

  private exportOf(r: ResolvedState): NonNullable<ExtensionsController['exportCache']> {
    const key = `${r.snapshot.as_of_sequence}|${r.snapshot.evaluated_at}|${this.trust.version}`;
    if (this.exportCache?.key !== key) {
      const body = Buffer.from(r.state.wrps.map((w) => JSON.stringify(w) + '\n').join(''), 'utf8');
      this.exportCache = { key, body, sha256: sha256Hex(body), records: r.state.wrps.length };
    }
    return this.exportCache;
  }

  /** What can be downloaded for a register state: URL, size and SHA-256 of each file. As a signed statement it vouches for the files. */
  @Get('x/export')
  exportManifest(@Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const r = this.reg.resolve(q, '');
    const e = this.exportOf(r);
    const state = new URLSearchParams({ as_of_sequence: r.snapshot.as_of_sequence, evaluated_at: r.snapshot.evaluated_at });
    this.out.send(req, res, 'x_export', {
      snapshot: r.snapshot,
      files: [
        {
          name: 'wrp.jsonl',
          description: 'Every WRP of the register state, one JSON object (WalletRelyingParty) per line, ordered by wrpId',
          url: `${this.cfg.publicBaseUrl}/x/export/wrp.jsonl?${state}`,
          media_type: 'application/x-ndjson',
          records: e.records,
          bytes: e.body.length,
          sha256: e.sha256,
        },
      ],
    }, { fixed: r.fixed, maxAge: r.maxAge });
  }

  @Get('x/export/wrp.jsonl')
  exportWrps(@Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const r = this.reg.resolve(q, '');
    const e = this.exportOf(r);
    res.setHeader('Cache-Control', r.fixed ? 'public, max-age=31536000, immutable' : `public, max-age=${Math.min(r.maxAge ?? Infinity, this.out.defaultMaxAge())}`);
    res.setHeader('Content-Disposition', `attachment; filename="wrp-${r.snapshot.as_of_sequence}.jsonl"`);
    res.setHeader('Digest', `sha-256=${Buffer.from(e.sha256, 'hex').toString('base64')}`);
    res.status(200).type('application/x-ndjson').send(e.body);
  }

  /* ---------- event stream (Server-Sent Events) ---------- */

  private static frame(e: LogEvent): string {
    return `id: ${e.sequence_number}\nevent: ${e.event_type}\ndata: ${JSON.stringify(e)}\n\n`;
  }

  /**
   * New events of the log as they are published. A client that reconnects
   * sends Last-Event-ID (browsers do so themselves) or after_sequence and
   * receives everything after it, so no event is missed.
   */
  @Get('x/events/stream')
  stream(@Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const lastId = req.header('last-event-id');
    const after = q.seq('after_sequence') ?? (lastId && /^[0-9]+$/.test(lastId) ? BigInt(lastId) : BigInt(this.log.head));
    if (after > BigInt(this.log.head)) throw new ApiError(400, 'after_sequence is greater than the head of the event log');
    if (this.streams.size >= MAX_STREAMS) throw new ApiError(503, 'Too many open event streams', {}, { 'Retry-After': '30' });

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.write(`retry: 10000\n: log ${this.log.id.log_id} epoch ${this.log.id.log_epoch}\n\n`);
    (res as Response & { sent?: number }).sent = Number(after);
    this.streams.add(res);
    this.flush(res);
    const beat = setInterval(() => res.write(': keep-alive\n\n'), HEARTBEAT_MS);
    req.on('close', () => {
      clearInterval(beat);
      this.streams.delete(res);
    });
  }

  private flush(res: Response & { sent?: number }): void {
    for (let s = (res.sent ?? 0) + 1; s <= this.log.head; s++) res.write(ExtensionsController.frame(this.log.bySequence(s)!));
    res.sent = this.log.head;
  }

  private push(): void {
    for (const res of this.streams) this.flush(res);
  }

  /* ---------- Atom feed ---------- */

  /** The latest events, newest first, for feed readers. Optional wrp_id. */
  @Get('x/feed.atom')
  feed(@Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const wrpId = q.exact('wrp_id');
    const b = this.cfg.publicBaseUrl;
    const entries: LogEvent[] = [];
    for (let s = this.log.head; s >= 1 && entries.length < FEED_ENTRIES; s--) {
      const e = this.log.bySequence(s)!;
      if (wrpId === undefined || e.wrp_id === wrpId) entries.push(e);
    }
    const names = new Map(this.reg.get(this.log.head, this.reg.latest().evaluatedAt).wrps.map((w) => [w.wrpId, w.tradeName ?? w.legalPerson?.legalName[0] ?? w.wrpId]));
    const label: Record<string, string> = {
      registration_recorded: 'Registration recorded',
      certificate_issued: 'Certificate issued',
      certificate_revoked: 'Certificate revoked',
    };
    const updated = entries[0]?.published_at ?? new Date(0).toISOString();
    const self = `${b}/x/feed.atom${wrpId ? `?wrp_id=${encodeURIComponent(wrpId)}` : ''}`;
    const title = `API4RPRI events${wrpId ? ` of ${names.get(wrpId) ?? wrpId}` : ''}${this.cfg.mirror ? ' (unofficial mirror)' : ''}`;
    const body =
      `<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">\n` +
      `<title>${xml(title)}</title>\n<id>urn:uuid:${xml(this.log.id.log_id)}${wrpId ? `:${xml(wrpId)}` : ''}</id>\n` +
      `<updated>${updated}</updated>\n<link rel="self" href="${xml(self)}"/>\n<link rel="alternate" type="text/html" href="${xml(b)}/ui"/>\n` +
      `<author><name>${xml(this.cfg.mirrorOperator ?? this.cfg.registrarId)}</name></author>\n` +
      entries
        .map((e) => {
          const who = names.get(e.wrp_id) ?? e.wrp_id;
          const detail = e.event_type === 'certificate_revoked' ? ` (${e.revocation_reason}, effective ${e.effective_at})` : '';
          return (
            `<entry>\n<title>${xml(`${label[e.event_type] ?? e.event_type}: ${who}`)}</title>\n<id>urn:uuid:${xml(e.event_id)}</id>\n` +
            `<updated>${e.published_at}</updated>\n` +
            `<link rel="alternate" type="text/html" href="${xml(`${b}/ui#/wrp/${encodeURIComponent(e.wrp_id)}`)}"/>\n` +
            `<link rel="related" type="application/json" href="${xml(`${b}/certificate-events/${e.event_id}`)}"/>\n` +
            `<summary>${xml(`Event ${e.sequence_number}: ${label[e.event_type] ?? e.event_type} for ${who} (${e.wrp_id})${detail}`)}</summary>\n</entry>\n`
          );
        })
        .join('') +
      `</feed>\n`;
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.status(200).type('application/atom+xml').send(body);
  }

  /* ---------- CA certificates of the source ---------- */

  /** The CA certificates x_verification was checked against (PEM bundle). */
  @Get('x/source-ca.pem')
  sourceCa(@Res() res: Response): void {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.type('application/x-pem-file').send(this.trust.pem());
  }

  /* ---------- page for people ---------- */

  @Get('ui')
  page(@Res() res: Response): void {
    this.ui ??= fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'ui.html'), 'utf8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.type('text/html').send(this.ui);
  }
}

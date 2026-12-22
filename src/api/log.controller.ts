import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError } from '../common/api-error';
import { LogEvent } from '../common/types';
import { EventLogService } from '../log/event-log.service';
import { parseArtifact } from '../hub/mapping';
import { RegisterService } from '../register/register.service';
import { SyncService } from '../sync/sync.service';
import { Query } from './query';
import { ResponderService } from './responder.service';

const hex = (b: Buffer) => b.toString('hex');

/** Register state (clause 5.3), event log (clause 5.6.3) and Merkle tree (clause 5.6.4). */
@Controller()
export class LogController {
  constructor(
    private readonly log: EventLogService,
    private readonly reg: RegisterService,
    private readonly sync: SyncService,
    private readonly out: ResponderService,
  ) {}

  private treeSize(q: Query, name: string, required: boolean): number {
    const v = q.seq(name);
    if (v === undefined) {
      if (required) throw new ApiError(400, `Parameter ${name} is required`);
      return this.log.head;
    }
    if (v > BigInt(this.log.head)) throw new ApiError(400, `${name} is greater than the head of the event log`); // API-5.6.4-05
    return Number(v);
  }

  @Get('snapshot')
  snapshot(@Req() req: Request, @Res() res: Response): void {
    const { n, evaluatedAt } = this.reg.latest();
    const next = this.reg.nextChange(n, Date.now());
    const body: Record<string, unknown> = {
      snapshot: this.reg.snapshotOf(n, evaluatedAt),
      log_head_sequence: String(this.log.head),
    };
    const synced = this.sync.status().lastSuccessAt;
    if (synced) body.synced_at = synced;
    if (next !== undefined) body.next_change_at = new Date(next).toISOString();
    const maxAge = next !== undefined ? Math.floor((next - Date.now()) / 1000) : undefined;
    this.out.send(req, res, 'register_snapshot', body, { fixed: false, maxAge });
  }

  @Get('certificate-events')
  events(@Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const head = this.log.head;
    const limit = q.limit(25, 500);
    const after = q.seq('after_sequence') ?? 0n;
    const throughRaw = q.seq('through_sequence');
    if (throughRaw !== undefined && throughRaw > BigInt(head)) {
      throw new ApiError(400, 'through_sequence is greater than the head of the event log'); // API-5.6.3-12
    }
    const through = Number(throughRaw ?? BigInt(head));
    const wrpId = q.exact('wrp_id');
    const certificateType = q.oneOf('certificate_type', ['access_certificate', 'registration_certificate'] as const);
    const eventType = q.oneOf('event_type', ['certificate_issued', 'certificate_revoked', 'registration_recorded'] as const);

    const typeOf = (e: LogEvent): string | undefined => {
      if (e.event_type === 'certificate_issued') return e.certificate && parseArtifact(e.certificate).certificateType;
      if (e.event_type === 'certificate_revoked') return this.certTypeByFingerprint(e.certificate_fingerprint);
      return undefined; // registration_recorded never matches certificate_type (API-5.6.3-11)
    };

    const data: LogEvent[] = [];
    let seq = after > BigInt(through) ? through : Number(after);
    let last = seq;
    while (seq < through && data.length < limit) {
      seq++;
      const e = this.log.bySequence(seq)!;
      last = seq;
      if (wrpId !== undefined && e.wrp_id !== wrpId) continue;
      if (eventType !== undefined && e.event_type !== eventType) continue;
      if (certificateType !== undefined && typeOf(e) !== certificateType) continue;
      data.push(e);
    }
    const body = {
      log_id: this.log.id.log_id,
      log_epoch: this.log.id.log_epoch,
      through_sequence: String(through),
      data,
      pagination: { limit, next_after_sequence: last < through ? String(last) : null },
    };
    // A page with explicit through_sequence reads a fixed range (API-5.1.5-01).
    this.out.send(req, res, 'certificate_event_page', body, { fixed: throughRaw !== undefined });
  }

  /** certificateType per fingerprint, extended as the log grows. */
  private certTypes = new Map<string, string>();
  private certTypesUpTo = 0;
  private certTypeByFingerprint(fp: string | undefined): string | undefined {
    for (; this.certTypesUpTo < this.log.head; this.certTypesUpTo++) {
      const e = this.log.bySequence(this.certTypesUpTo + 1)!;
      if (e.event_type === 'certificate_issued' && e.certificate) {
        const p = parseArtifact(e.certificate);
        this.certTypes.set(p.fingerprint, p.certificateType);
      }
    }
    return fp ? this.certTypes.get(fp) : undefined;
  }

  @Get('certificate-events/:event_id')
  event(@Param('event_id') id: string, @Req() req: Request, @Res() res: Response): void {
    const e = this.log.byEventId(id);
    if (!e) throw new ApiError(404, `No event ${id}`);
    this.out.send(req, res, 'certificate_event', e as unknown as Record<string, unknown>, { fixed: true });
  }

  @Get('logs/public-certificates/tree-head')
  treeHead(@Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const given = q.params.has('tree_size');
    const n = this.treeSize(q, 'tree_size', false);
    const body: Record<string, unknown> = {
      log_id: this.log.id.log_id,
      log_epoch: this.log.id.log_epoch,
      hash_algorithm: 'sha-256',
      tree_size: String(n),
      root_hash: hex(this.log.merkle().root(n)),
    };
    if (n > 0) body.timestamp = this.log.bySequence(n)!.published_at;
    this.out.send(req, res, 'log_tree_head', body, { fixed: given });
  }

  @Get('logs/public-certificates/proofs/inclusion')
  inclusion(@Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const given = q.params.has('tree_size');
    const n = this.treeSize(q, 'tree_size', false);
    const s = q.seq('sequence_number');
    if (s === undefined) throw new ApiError(400, 'Parameter sequence_number is required');
    if (s < 1n || s > BigInt(n)) throw new ApiError(400, 'sequence_number is outside the tree'); // API-5.6.4-05
    const m = Number(s) - 1;
    const tree = this.log.merkle();
    this.out.send(req, res, 'log_inclusion_proof', {
      log_id: this.log.id.log_id,
      log_epoch: this.log.id.log_epoch,
      hash_algorithm: 'sha-256',
      tree_size: String(n),
      sequence_number: String(s),
      leaf_index: m,
      leaf_hash: hex(tree.leaf(m)),
      audit_path: tree.auditPath(m, n).map(hex),
    }, { fixed: given });
  }

  @Get('logs/public-certificates/proofs/consistency')
  consistency(@Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const first = this.treeSize(q, 'first_tree_size', true);
    const second = this.treeSize(q, 'second_tree_size', true);
    if (first < 1 || first > second) throw new ApiError(400, 'Requires 1 <= first_tree_size <= second_tree_size');
    this.out.send(req, res, 'log_consistency_proof', {
      log_id: this.log.id.log_id,
      log_epoch: this.log.id.log_epoch,
      hash_algorithm: 'sha-256',
      first_tree_size: String(first),
      second_tree_size: String(second),
      consistency_path: this.log.merkle().consistency(first, second).map(hex),
    }, { fixed: true });
  }
}

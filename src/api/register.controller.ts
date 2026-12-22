import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError } from '../common/api-error';
import { IntendedUse, ProvidedAttestation, WalletRelyingParty } from '../common/types';
import { cmpKeys, cmpUtf8 } from '../common/util';
import { RegisterService, ResolvedState } from '../register/register.service';
import { Query } from './query';
import { ResponderService } from './responder.service';
import {
  CHECK_PARAMS,
  IU_FILTERS,
  WRP_FILTERS,
  checkIntendedUse,
  matchWrp,
  matchingUses,
  parseIuFilter,
  parseWrpFilter,
} from './search';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 500;

/** Cursor pagination by sort key (clause 5.4.4). */
function paginate<T>(
  items: T[],
  key: (t: T) => string[],
  r: ResolvedState,
  q: Query,
  reg: RegisterService,
  filterKey: string,
): { page: T[]; pagination: Record<string, unknown>; next?: string } {
  const limit = q.limit(DEFAULT_LIMIT, MAX_LIMIT);
  let start = 0;
  if (r.cursor) {
    const after = r.cursor.k;
    start = items.findIndex((it) => cmpKeys(key(it), after) > 0);
    if (start < 0) start = items.length;
  }
  const page = items.slice(start, start + limit);
  const hasNext = start + limit < items.length;
  const pagination: Record<string, unknown> = { limit, has_next_page: hasNext };
  let next: string | undefined;
  if (hasNext) {
    const cursor = reg.encodeCursor(r, filterKey, key(page[page.length - 1]));
    pagination.next_cursor = cursor;
    next = `${q.path}?${q.withReplaced({ cursor, as_of_sequence: undefined, evaluated_at: undefined })}`;
  }
  return { page, pagination, next };
}

function findWrp(wrps: WalletRelyingParty[], id: string): WalletRelyingParty {
  // API-5.4.1-07 / -08: wrpId has precedence; an ambiguous identifier value is 400.
  const exact = wrps.find((w) => w.wrpId === id);
  if (exact) return exact;
  const byIdentifier = wrps.filter((w) => w.identifier.some((i) => i.identifier === id));
  if (byIdentifier.length === 0) throw new ApiError(404, `No wallet-relying party with identifier ${id}`);
  if (byIdentifier.length > 1) throw new ApiError(400, `Identifier ${id} matches more than one wallet-relying party`);
  return byIdentifier[0];
}

@Controller()
export class RegisterController {
  constructor(
    private readonly reg: RegisterService,
    private readonly out: ResponderService,
  ) {}

  @Get('wrp')
  searchWrp(@Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const filterKey = q.filterKey(WRP_FILTERS);
    const f = parseWrpFilter(q);
    const r = this.reg.resolve(q, filterKey);
    const matched = r.state.wrps.map((w) => matchWrp(w, f)).filter((w): w is WalletRelyingParty => !!w);
    const { page, pagination, next } = paginate(matched, (w) => [w.wrpId], r, q, this.reg, filterKey);
    this.out.send(req, res, 'wrp_page', {
      snapshot: r.snapshot,
      summary: { matched_wrp_count: matched.length },
      data: page,
      pagination,
    }, { fixed: r.fixed, maxAge: r.maxAge, next });
  }

  // Declared before wrp/:identifier (API-5.1.1-06).
  @Get('wrp/check-intended-use')
  check(@Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const f = parseIuFilter(q, false);
    const r = this.reg.resolve(q, q.filterKey(CHECK_PARAMS));
    const data = checkIntendedUse(r.state.wrps, f);
    this.out.send(req, res, 'intended_use_check', { snapshot: r.snapshot, data }, { fixed: r.fixed, maxAge: r.maxAge });
  }

  @Get('wrp/:identifier')
  getWrp(@Param('identifier') id: string, @Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const r = this.reg.resolve(q, '');
    const w = findWrp(r.state.wrps, id);
    this.out.send(req, res, 'wrp', { snapshot: r.snapshot, data: w }, { fixed: r.fixed, maxAge: r.maxAge });
  }

  @Get('wrp/:identifier/services/:serviceIdentifier')
  getWrpService(
    @Param('identifier') id: string,
    @Param('serviceIdentifier') sid: string,
    @Req() req: Request,
    @Res() res: Response,
  ): void {
    const q = new Query(req);
    const r = this.reg.resolve(q, '');
    const w = findWrp(r.state.wrps, id);
    const reduced = matchWrp(w, { serviceIdentifier: sid });
    if (!reduced) throw new ApiError(404, `Wallet-relying party ${w.wrpId} has no service ${sid}`); // API-5.4.1-10
    this.out.send(req, res, 'wrp', { snapshot: r.snapshot, data: reduced }, { fixed: r.fixed, maxAge: r.maxAge });
  }

  @Get('intended-uses')
  searchIntendedUses(@Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const filterKey = q.filterKey(IU_FILTERS);
    const f = parseIuFilter(q);
    const r = this.reg.resolve(q, filterKey);
    const uses: IntendedUse[] = [];
    let wrpCount = 0;
    for (const w of r.state.wrps) {
      const m = [...matchingUses(w, f)].sort((a, b) => cmpUtf8(a.intendedUseIdentifier, b.intendedUseIdentifier));
      if (m.length) wrpCount++;
      uses.push(...m);
    }
    const { page, pagination, next } = paginate(uses, (u) => [u.wrpId, u.intendedUseIdentifier], r, q, this.reg, filterKey);
    this.out.send(req, res, 'intended_use_page', {
      snapshot: r.snapshot,
      summary: { matched_intended_use_count: uses.length, matched_wrp_count: wrpCount },
      data: page,
      pagination,
    }, { fixed: r.fixed, maxAge: r.maxAge, next });
  }

  @Get('intended-uses/:intendedUseIdentifier')
  getIntendedUse(@Param('intendedUseIdentifier') id: string, @Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const r = this.reg.resolve(q, '');
    // First match in wrpId order; uniqueness across WRPs is an open point of the draft (clause 5.4.2).
    const iu = r.state.wrps.flatMap((w) => w.intendedUses).find((u) => u.intendedUseIdentifier === id);
    if (!iu) throw new ApiError(404, `No intended use ${id}`);
    this.out.send(req, res, 'intended_use', { snapshot: r.snapshot, data: iu }, { fixed: r.fixed, maxAge: r.maxAge });
  }

  @Get('provided-attestations')
  searchProvidedAttestations(@Req() req: Request, @Res() res: Response): void {
    const q = new Query(req);
    const names = ['identifier', 'serviceIdentifier', 'credentialFormat', 'providedAttestation'] as const;
    const filterKey = q.filterKey(names);
    const f = {
      identifier: q.exact('identifier'),
      serviceIdentifier: q.exact('serviceIdentifier'),
      credentialFormat: q.exact('credentialFormat'),
      providedAttestation: q.exact('providedAttestation'),
    };
    const r = this.reg.resolve(q, filterKey);
    type Entry = ProvidedAttestation & { wrpId: string; serviceIdentifier?: string; _pos: number };
    const entries: Entry[] = [];
    const wrpIds = new Set<string>();
    for (const w of r.state.wrps) {
      if (f.identifier !== undefined && w.wrpId !== f.identifier && !w.identifier.some((i) => i.identifier === f.identifier)) continue;
      const services = [...w.services].sort((a, b) => cmpUtf8(a.serviceIdentifier ?? '', b.serviceIdentifier ?? ''));
      for (const s of services) {
        if (f.serviceIdentifier !== undefined && s.serviceIdentifier !== f.serviceIdentifier) continue;
        s.providesAttestations.forEach((p, i) => {
          if (f.credentialFormat !== undefined && p.format !== f.credentialFormat) return;
          if (f.providedAttestation !== undefined && p.type !== f.providedAttestation) return;
          entries.push({ ...p, wrpId: w.wrpId, ...(s.serviceIdentifier ? { serviceIdentifier: s.serviceIdentifier } : {}), _pos: i });
          wrpIds.add(w.wrpId);
        });
      }
    }
    const key = (e: Entry) => [e.wrpId, e.serviceIdentifier ?? '', String(e._pos).padStart(10, '0')];
    const { page, pagination, next } = paginate(entries, key, r, q, this.reg, filterKey);
    this.out.send(req, res, 'provided_attestation_page', {
      snapshot: r.snapshot,
      summary: { matched_attestation_count: entries.length, matched_wrp_count: wrpIds.size },
      data: page.map(({ _pos, ...e }) => e),
      pagination,
    }, { fixed: r.fixed, maxAge: r.maxAge, next });
  }
}

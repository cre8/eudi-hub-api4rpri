import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Query } from '../api/query';
import { ApiError } from '../common/api-error';
import { AnalysisService, Body, CHANGES_EVENTS, QUALITY_FINDINGS, gzipOf } from './analysis.service';
import { rolesOf } from './analytics';
import { changes, findings } from './changes';
import type { Party, SearchFilters } from './contract';
import { csv } from './csv';
import { credential, field } from './stats';
import { type Paging, pageOf, useRefView, useView } from './views';

/** Longest search text that is looked at. */
const MAX_QUERY = 200;
const FILTERS = ['role', 'sector', 'authority', 'family', 'asks', 'issues', 'category', 'changed', 'finding', 'field', 'with', 'combo'] as const satisfies readonly (keyof SearchFilters)[];

/** A filter; without a value it is not set, as in a form. */
const filter = (q: Query, name: string): string | undefined => q.str(name) || undefined;

function required(q: Query, name: string): string {
  const v = filter(q, name);
  if (v === undefined) throw new ApiError(400, `Parameter ${name} is required`);
  return v;
}

function searchFilters(q: Query): SearchFilters {
  const filters: SearchFilters = { q: q.str('q')?.slice(0, MAX_QUERY) };
  for (const name of FILTERS) filters[name] = filter(q, name);
  return filters;
}

/** The reader knows the kinds of events that came with revision 2. */
const extended = (q: Query): boolean => q.str('extended') === 'true';

function paging(q: Query, limit: number, max: number): Paging {
  const offset = q.str('offset');
  if (offset !== undefined && !/^[0-9]{1,15}$/.test(offset)) throw new ApiError(400, 'offset must be a non-negative integer');
  return { offset: Number(offset ?? 0), limit: q.limit(limit, max) };
}

/**
 * The analysis resources (contract.ts), which the EUDI Hub Monitor reads. JSON only and never
 * signed: groupings, categories and findings are this service's reading of the register and
 * not register content. Only the latest register state is analysed.
 */
@Controller('x')
export class AnalysisController {
  constructor(private readonly analysis: AnalysisService) {}

  private query(req: Request): Query {
    const q = new Query(req);
    for (const name of ['as_of_sequence', 'evaluated_at']) {
      if (q.params.has(name)) throw new ApiError(400, `Parameter ${name} is not supported: the analysis is of the latest register state only`);
    }
    return q;
  }

  private send(req: Request, res: Response, body: Body, type = 'application/json', headers: Record<string, string> = {}): void {
    const gzip = req.acceptsEncodings('gzip') ? gzipOf(body) : undefined;
    // Compressed and plain are two representations, and a strong ETag names one.
    const etag = `"${body.hash}${gzip ? '-gzip' : ''}"`;
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('ETag', etag);
    const known = (req.header('if-none-match') ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
    if (known.includes(etag) || known.includes('*')) {
      res.status(304).end();
      return;
    }
    res.status(200).setHeader('Content-Type', `${type}; charset=utf-8`);
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    if (gzip) res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', (gzip ?? body.bytes).length);
    res.end(gzip ?? body.bytes);
  }

  @Get('vocabulary')
  vocabulary(@Req() req: Request, @Res() res: Response): void {
    this.query(req);
    this.send(req, res, this.analysis.fixed('vocabulary'));
  }

  /* ---------- statistics ---------- */

  @Get('stats/overview')
  overview(@Req() req: Request, @Res() res: Response): void {
    this.send(req, res, this.analysis.fixed(extended(this.query(req)) ? 'overviewExtended' : 'overview'));
  }

  @Get('stats/credentials')
  credentials(@Req() req: Request, @Res() res: Response): void {
    this.query(req);
    this.send(req, res, this.analysis.fixed('credentials'));
  }

  @Get('stats/credential')
  credential(@Req() req: Request, @Res() res: Response): void {
    const id = required(this.query(req), 'id');
    const body = this.analysis.answer(`credential ${id}`, (s) => credential(s.a, id));
    if (!body) throw new ApiError(404, `No credential ${id}`);
    this.send(req, res, body);
  }

  @Get('stats/fields')
  fields(@Req() req: Request, @Res() res: Response): void {
    this.send(req, res, this.analysis.byFamily('fields', filter(this.query(req), 'family')));
  }

  @Get('stats/field')
  field(@Req() req: Request, @Res() res: Response): void {
    const key = required(this.query(req), 'key');
    const body = this.analysis.answer(`field ${key}`, (s) => field(s.a, key));
    if (!body) throw new ApiError(404, `No intended use asks for the field ${key}`);
    this.send(req, res, body);
  }

  @Get('stats/combinations')
  combinations(@Req() req: Request, @Res() res: Response): void {
    this.send(req, res, this.analysis.byFamily('combinations', filter(this.query(req), 'family')));
  }

  @Get('stats/ecosystem')
  ecosystem(@Req() req: Request, @Res() res: Response): void {
    this.query(req);
    this.send(req, res, this.analysis.fixed('ecosystem'));
  }

  /* ---------- lists ---------- */

  @Get('uses')
  uses(@Req() req: Request, @Res() res: Response): void {
    const q = this.query(req);
    const [family, category, key] = ['family', 'category', 'field'].map((name) => filter(q, name));
    const page = paging(q, 50, 100);
    this.send(
      req,
      res,
      this.analysis.answer(undefined, ({ a }) =>
        pageOf(
          (family ? a.usesOfFamily(family) : a.uses).filter((u) => (!category || u.use.categories.includes(category)) && (!key || a.reaches(u, key))),
          page,
          useRefView,
        ),
      )!,
    );
  }

  @Get('search/options')
  searchOptions(@Req() req: Request, @Res() res: Response): void {
    this.query(req);
    this.send(req, res, this.analysis.fixed('searchOptions'));
  }

  @Get('search')
  search(@Req() req: Request, @Res() res: Response): void {
    const q = this.query(req);
    const filters = searchFilters(q);
    const page = paging(q, 50, 100);
    this.send(req, res, this.analysis.answer(undefined, (s) => s.search.search(filters, page))!);
  }

  /** The search as a table for a spreadsheet: every match, one line per intended use. */
  @Get('search.csv')
  searchCsv(@Req() req: Request, @Res() res: Response): void {
    const q = this.query(req);
    const lang = q.str('lang') || 'en';
    if (lang !== 'en' && lang !== 'de') throw new ApiError(400, 'lang must be en or de');
    const filters = searchFilters(q);
    // The whole register is what most people download, and the largest table.
    // A blank filter is one: only the text is trimmed, as in the search.
    const whole = !filters.q?.trim() && !FILTERS.some((name) => filters[name]);
    const key = whole ? `csv ${lang}` : undefined;
    const body = this.analysis.body(key, (s) => csv(s.a, s.search.matches(filters), lang))!;
    const date = this.analysis.current().syncedAt.slice(0, 10);
    this.send(req, res, body, 'text/csv', { 'Content-Disposition': `attachment; filename="eudi-register-${date}.csv"` });
  }

  /** A party that is registered now, by the hub's id. */
  @Get('parties/:id')
  party(@Param('id') id: string, @Req() req: Request, @Res() res: Response): void {
    this.query(req);
    const body = this.analysis.answer(undefined, ({ a }): Party | undefined => {
      const rp = a.rp(id);
      if (!rp) return undefined;
      const { roles: _r, provides, uses, ...rest } = rp;
      const role = rolesOf(rp);
      return {
        ...rest,
        role,
        provides: provides.map((p) => ({ format: p.format, type: p.type, family: p.family, createdAt: p.createdAt })),
        uses: uses.map((u) => useView(rp, u)),
        sameRole: a.rps.filter((r) => rolesOf(r) === role).length,
        sameSector: a.rps.filter((r) => r.isPublic === rp.isPublic).length,
      };
    });
    if (!body) throw new ApiError(404, `No party ${id} in the register`);
    this.send(req, res, body);
  }

  @Get('changes')
  changes(@Req() req: Request, @Res() res: Response): void {
    const q = this.query(req);
    const filters = { topic: filter(q, 'topic'), kind: filter(q, 'kind'), month: filter(q, 'month'), party: filter(q, 'party') };
    const more = extended(q);
    const page = paging(q, CHANGES_EVENTS, 500);
    const plain = !Object.values(filters).some(Boolean) && page.offset === 0 && page.limit === CHANGES_EVENTS;
    this.send(req, res, plain ? this.analysis.fixed(more ? 'changesExtended' : 'changes') : this.analysis.answer(undefined, (s) => changes(s.events, { ...filters, extended: more }, page, (id) => !!s.a.rp(id)))!);
  }

  @Get('quality')
  quality(@Req() req: Request, @Res() res: Response): void {
    this.query(req);
    this.send(req, res, this.analysis.fixed('quality'));
  }

  @Get('quality/findings')
  findings(@Req() req: Request, @Res() res: Response): void {
    const q = this.query(req);
    const rule = filter(q, 'rule');
    const page = paging(q, QUALITY_FINDINGS, 500);
    this.send(req, res, this.analysis.answer(undefined, (s) => findings(s.issues, rule, page))!);
  }
}

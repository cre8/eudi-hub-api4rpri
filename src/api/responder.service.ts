import { Inject, Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { APP_CONFIG, AppConfig } from '../config';
import { ApiError } from '../common/api-error';
import { SignerService } from '../crypto/signer.service';
import { Query } from './query';

export interface SendOptions {
  /** Response for a fixed register state or a fixed log range (API-5.1.5-01). */
  fixed: boolean;
  /** For responses that are not fixed: seconds until the content can change. */
  maxAge?: number;
  /** Link header with rel=next (API-5.4.4-03). */
  next?: string;
}

/**
 * Sends a response of a resource of Table 1 as application/json or as a
 * signed statement (application/jwt), chosen by the Accept header
 * (API-5.1.4-01, API-5.1.4-02).
 */
@Injectable()
export class ResponderService {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly signer: SignerService,
  ) {}

  /** Seconds after which a response for the latest state may be stale. */
  defaultMaxAge(): number {
    return Math.floor(this.cfg.syncIntervalMs / 1000);
  }

  send(req: Request, res: Response, statementType: string, body: Record<string, unknown>, opts: SendOptions): void {
    res.setHeader('Vary', 'Accept'); // API-5.1.5-04
    const type = req.accepts(['application/jwt', 'application/json']);
    if (!type) throw new ApiError(406, 'Neither application/json nor application/jwt is acceptable');

    if (opts.fixed) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); // API-5.1.5-02
    } else {
      const maxAge = Math.min(opts.maxAge ?? Infinity, this.defaultMaxAge());
      res.setHeader('Cache-Control', `public, max-age=${maxAge}`); // API-5.1.5-03
    }
    if (opts.next) res.setHeader('Link', `<${opts.next}>; rel="next"`);

    if (type === 'application/json') {
      res.status(200).type('application/json').send(JSON.stringify(body));
      return;
    }
    const q = new Query(req);
    const iat = Math.floor(Date.now() / 1000);
    const payload = {
      ...body,
      iss: this.cfg.publicBaseUrl,
      iat,
      statement_type: statementType,
      request: { method: 'GET', path: q.path, query: q.serialised() },
      // Not part of EN 319 486: the statement is made by a mirror, not by the registrar.
      ...(this.cfg.mirror ? { x_mirror: { unofficial: true, source_api: this.cfg.hubBaseUrl } } : {}),
    };
    res.setHeader('x-jku-url', `${this.cfg.publicBaseUrl}/.well-known/jwks.json`); // PRO-5.2-25
    res.status(200).type('application/jwt').send(this.signer.signJws('register-statement+jwt', payload, iat));
  }
}

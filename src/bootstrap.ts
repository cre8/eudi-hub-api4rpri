import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { AppConfig } from './config';
import { monitorSite } from './monitor/site';

const SUBSCRIPTIONS = /^\/x\/subscriptions(\/|$)/;

/** HTTP behaviour of the whole service: read-only, except for the subscriptions. */
export function configureApp(app: NestExpressApplication, cfg: AppConfig): void {
  app.disable('x-powered-by');
  app.set('etag', 'strong');
  // The client address (for rate limits) is taken from X-Forwarded-For only if a proxy on a private network sent it.
  app.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal']);
  app.enableShutdownHooks();
  if (cfg.monitor) app.use(monitorSite(cfg.monitor, !!cfg.notifications));
  // The API is read-only (API-5.1.1-05): every other method is refused. Subscriptions are not part of the API4RPRI.
  app.use((req: Request, res: Response, next: () => void) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    if (cfg.notifications && SUBSCRIPTIONS.test(req.path) && (req.method === 'POST' || req.method === 'DELETE')) return next();
    res.status(405).setHeader('Allow', 'GET, HEAD');
    res.type('application/json').send(JSON.stringify({ error: 'method_not_allowed', message: 'The API4RPRI is read-only' }));
  });
  // Every website may read the register, but none may subscribe its visitors: no CORS there.
  app.enableCors((req: Request, cb: (err: Error | null, options: Record<string, unknown>) => void) =>
    cb(null, SUBSCRIPTIONS.test(req.path) ? { origin: false } : { origin: '*', methods: ['GET', 'HEAD'], exposedHeaders: ['Link', 'x-jku-url', 'ETag'] }),
  );
}

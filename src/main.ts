import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import type { Request, Response } from 'express';
import { loadConfig } from './config';

async function bootstrap(): Promise<void> {
  const cfg = loadConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.disable('x-powered-by');
  app.set('etag', 'strong');
  app.enableShutdownHooks();
  // The API is read-only (API-5.1.1-05): every other method is refused.
  app.use((req: Request, res: Response, next: () => void) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    res.status(405).setHeader('Allow', 'GET, HEAD');
    res.type('application/json').send(JSON.stringify({ error: 'method_not_allowed', message: 'The API4RPRI is read-only' }));
  });
  app.enableCors({ origin: '*', methods: ['GET', 'HEAD'], exposedHeaders: ['Link', 'x-jku-url', 'ETag'] });
  await app.listen(cfg.port);
  new Logger('bootstrap').log(`API4RPRI listening on ${cfg.port}, public base URL ${cfg.publicBaseUrl}`);
}

void bootstrap();

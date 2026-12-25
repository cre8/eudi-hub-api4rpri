import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { loadConfig } from './config';

async function bootstrap(): Promise<void> {
  const cfg = loadConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(cfg));
  configureApp(app, cfg);
  await app.listen(cfg.port);
  const log = new Logger('bootstrap');
  for (const problem of cfg.problems) log.error(problem);
  log.log(`API4RPRI listening on ${cfg.port}, public base URL ${cfg.publicBaseUrl}${cfg.monitor ? `, monitor on ${cfg.monitor.hostname}` : ''}`);
}

void bootstrap();

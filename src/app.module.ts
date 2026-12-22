import { Inject, Module, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { APP_CONFIG, AppConfig, loadConfig } from './config';
import { ApiExceptionFilter } from './common/api-error';
import { SignerService } from './crypto/signer.service';
import { EventLogService } from './log/event-log.service';
import { HubClient } from './hub/hub.client';
import { SyncService } from './sync/sync.service';
import { RegisterService } from './register/register.service';
import { ResponderService } from './api/responder.service';
import { RegisterController } from './api/register.controller';
import { LogController } from './api/log.controller';
import { DiscoveryController } from './api/discovery.controller';

@Module({
  controllers: [DiscoveryController, RegisterController, LogController],
  providers: [
    { provide: APP_CONFIG, useFactory: (): AppConfig => loadConfig() },
    { provide: APP_FILTER, useClass: ApiExceptionFilter },
    SignerService,
    EventLogService,
    HubClient,
    SyncService,
    RegisterService,
    ResponderService,
  ],
})
export class AppModule implements OnModuleInit, OnApplicationBootstrap {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly signer: SignerService,
    private readonly log: EventLogService,
    private readonly sync: SyncService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.signer.init();
    this.log.init();
    this.sync.init();
  }

  onApplicationBootstrap(): void {
    if (process.env.SYNC_DISABLED !== 'true') this.sync.start();
  }
}

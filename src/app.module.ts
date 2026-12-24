import { DynamicModule, Module, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AppConfig } from './config';
import { ApiExceptionFilter } from './common/api-error';
import { CoreModule } from './core.module';
import { SignerService } from './crypto/signer.service';
import { EventLogService } from './log/event-log.service';
import { SourceTrustService } from './hub/source-trust.service';
import { SyncService } from './sync/sync.service';
import { ResponderService } from './api/responder.service';
import { RegisterController } from './api/register.controller';
import { LogController } from './api/log.controller';
import { DiscoveryController } from './api/discovery.controller';
import { ExtensionsController } from './api/extensions.controller';
import { AnalysisController } from './analysis/analysis.controller';
import { AnalysisService } from './analysis/analysis.service';
import { AttestationRequestsController } from './notify/attestation-requests.controller';
import { NotificationsModule } from './notify/notifications.module';

@Module({})
export class AppModule implements OnModuleInit, OnApplicationBootstrap {
  static register(cfg: AppConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [CoreModule.register(cfg), ...(cfg.notifications ? [NotificationsModule.register(cfg.notifications)] : [])],
      controllers: [DiscoveryController, RegisterController, LogController, ExtensionsController, AttestationRequestsController, AnalysisController],
      providers: [{ provide: APP_FILTER, useClass: ApiExceptionFilter }, ResponderService, AnalysisService],
    };
  }

  constructor(
    private readonly signer: SignerService,
    private readonly log: EventLogService,
    private readonly sync: SyncService,
    private readonly trust: SourceTrustService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.signer.init();
    this.log.init();
    this.trust.init();
    this.sync.init();
  }

  onApplicationBootstrap(): void {
    if (process.env.SYNC_DISABLED !== 'true') this.sync.start();
  }
}

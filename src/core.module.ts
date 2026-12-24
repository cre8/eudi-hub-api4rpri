import { DynamicModule, Global, Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { APP_CONFIG, AppConfig } from './config';
import { SignerService } from './crypto/signer.service';
import { HubClient } from './hub/hub.client';
import { SourceTrustService } from './hub/source-trust.service';
import { EventLogService } from './log/event-log.service';
import { AttestationRequestsService } from './notify/attestation-requests.service';
import { RegisterService } from './register/register.service';
import { SyncService } from './sync/sync.service';

const SERVICES = [SignerService, EventLogService, HubClient, SourceTrustService, SyncService, RegisterService, AttestationRequestsService];

/** The register: its event log, the sync with the hub, and what is derived from them. */
@Global()
@Module({})
export class CoreModule {
  static register(cfg: AppConfig): DynamicModule {
    const config = { provide: APP_CONFIG, useValue: cfg };
    return { module: CoreModule, imports: [EventEmitterModule.forRoot()], providers: [config, ...SERVICES], exports: [config, ...SERVICES] };
  }
}

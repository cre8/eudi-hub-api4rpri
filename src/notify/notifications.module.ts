import { DynamicModule, Module } from '@nestjs/common';
import { MailModule, SmtpTransport } from '@nestjs/mail';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import type { NotificationsConfig } from '../config';
import { CloudflareTransport } from './cloudflare.transport';
import { DeliveryService } from './delivery.service';
import { ConfirmationMail, NotificationMail } from './mails';
import { NOTIFICATIONS_CONFIG, SubscriptionStore } from './subscription.store';
import { SubscriptionsController } from './subscriptions.controller';
import { SubscriptionsService } from './subscriptions.service';
import { WebhookClient, WebhookNetwork } from './webhook.client';

/** Webhook and e-mail notifications. Loaded only with NOTIFICATIONS_ENABLED=true. */
@Module({})
export class NotificationsModule {
  static register(cfg: NotificationsConfig): DynamicModule {
    return {
      module: NotificationsModule,
      imports: [
        ScheduleModule.forRoot(),
        // Requests per client address and minute; creating has its own limit.
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }]),
        ...(cfg.mail ? [MailModule.forRoot({ transport: 'cloudflare' in cfg.mail.by ? new CloudflareTransport(cfg.mail.by.cloudflare) : new SmtpTransport({ url: cfg.mail.by.smtpUrl, pool: true }), from: cfg.mail.from })] : []),
      ],
      controllers: [SubscriptionsController],
      providers: [
        { provide: NOTIFICATIONS_CONFIG, useValue: cfg },
        SubscriptionStore,
        SubscriptionsService,
        DeliveryService,
        WebhookNetwork,
        WebhookClient,
        ConfirmationMail,
        NotificationMail,
      ],
      exports: [SubscriptionStore],
    };
  }
}

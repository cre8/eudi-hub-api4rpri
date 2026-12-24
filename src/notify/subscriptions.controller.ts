import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Inject, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import { ApiError } from '../common/api-error';
import { filterPipe } from './attestation-filter.dto';
import { CreateSubscription } from './subscription.dto';
import { NOTIFICATIONS_CONFIG, Subscription, SubscriptionStore, TokenPurpose } from './subscription.store';
import { SubscriptionsService, view } from './subscriptions.service';
import type { NotificationsConfig } from '../config';

const bearer = (h: string | undefined): string | undefined => /^Bearer +(\S+)$/i.exec(h ?? '')?.[1];

/** Webhook and e-mail subscriptions. The only resources that accept something; not part of EN 319 486. */
@Controller('x/subscriptions')
@UseGuards(ThrottlerGuard)
export class SubscriptionsController {
  constructor(
    @Inject(NOTIFICATIONS_CONFIG) private readonly cfg: NotificationsConfig,
    private readonly store: SubscriptionStore,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  /** What is offered. */
  @Get()
  @Header('Cache-Control', 'public, max-age=300')
  offer(): Record<string, unknown> {
    return {
      channels: this.cfg.mail ? ['webhook', 'email'] : ['webhook'],
      ...(this.cfg.privacyNoticeUrl ? { privacy_notice_url: this.cfg.privacyNoticeUrl } : {}),
    };
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @Header('Cache-Control', 'no-store')
  async create(@Headers('content-type') type: string | undefined, @Body(filterPipe) body: CreateSubscription, @Res({ passthrough: true }) res: Response): Promise<Record<string, unknown>> {
    // A form on another website can send other types without asking.
    if (!/^application\/json\s*(;|$)/i.test(type ?? '')) throw new ApiError(415, 'Content-Type must be application/json');
    if (body.channel === 'webhook') return this.subscriptions.createWebhook(body);
    res.status(202);
    return this.subscriptions.createEmail(body);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  read(@Param('id') id: string, @Headers('authorization') auth?: string): Record<string, unknown> {
    return view(this.find(id, 'manage', bearer(auth)));
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id') id: string, @Headers('authorization') auth?: string): void {
    this.store.remove(this.find(id, 'manage', bearer(auth)).id);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  confirm(@Param('id') id: string, @Headers('authorization') auth?: string): Record<string, unknown> {
    return this.subscriptions.confirm(this.find(id, 'confirm', bearer(auth)));
  }

  /** Also for mail programs, which know only the URL (RFC 8058). */
  @Post(':id/unsubscribe')
  @HttpCode(204)
  unsubscribe(@Param('id') id: string, @Query('token') token?: string, @Headers('authorization') auth?: string): void {
    this.store.remove(this.find(id, 'unsubscribe', bearer(auth) ?? (typeof token === 'string' ? token : undefined)).id);
  }

  /** The same answer for an unknown subscription and a wrong token. */
  private find(id: string, purpose: TokenPurpose, token: string | undefined): Subscription {
    const s = this.store.authorised(id, purpose, token);
    if (!s) throw new ApiError(404, 'No such subscription, or the token is not valid for it');
    return s;
  }
}

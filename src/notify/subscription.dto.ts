import { Transform, Type } from 'class-transformer';
import { IsDefined, IsEmail, IsIn, IsObject, IsString, MaxLength, ValidateIf, ValidateNested } from 'class-validator';
import { AttestationFilter } from './attestation-filter.dto';

/** Body of POST /x/subscriptions. */
export class CreateSubscription {
  @IsIn(['webhook', 'email'])
  channel!: 'webhook' | 'email';

  /** Required for a webhook. */
  @ValidateIf((o: CreateSubscription) => o.channel === 'webhook' || o.url !== undefined)
  @IsString()
  @MaxLength(2000)
  url?: string;

  /** Required for e-mail. */
  @ValidateIf((o: CreateSubscription) => o.channel === 'email' || o.email !== undefined)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().replace(/@[^@]*$/, (d) => d.toLowerCase()) : value))
  @IsEmail({ allow_utf8_local_part: false })
  @MaxLength(254)
  email?: string;

  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AttestationFilter)
  filter!: AttestationFilter;
}

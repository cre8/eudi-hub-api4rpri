import { BadRequestException, ValidationError, ValidationPipe } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { asArray } from '../common/util';
import { CurrentRequest } from './attestation-requests.service';

export const MAX_TYPES = 20;

/** Which attestation requests are wanted. The names are those of the search (Table 5). */
export class AttestationFilter {
  /** wrpId or any other identifier of the relying party. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  identifier?: string;

  /** vct or doctype values; one of them has to match. */
  @IsOptional()
  @Transform(({ value }) => (value === undefined ? undefined : asArray(value)))
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_TYPES)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(500, { each: true })
  credentialMeta?: string[];

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  credentialFormat?: string;
}

const messages = (e: ValidationError): string[] => [...Object.values(e.constraints ?? {}), ...(e.children ?? []).flatMap(messages)];

/**
 * Unknown parameters are refused: a filter with a typing error in its name
 * would otherwise match everything.
 */
export const filterPipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  stopAtFirstError: true,
  exceptionFactory: (errors) => new BadRequestException(errors.flatMap(messages).join('; ')),
});

export function matchesFilter(r: CurrentRequest, f: AttestationFilter): boolean {
  return (
    (f.identifier === undefined || r.identifiers.includes(f.identifier)) &&
    (f.credentialMeta === undefined || f.credentialMeta.includes(r.type)) &&
    (f.credentialFormat === undefined || r.format === f.credentialFormat)
  );
}

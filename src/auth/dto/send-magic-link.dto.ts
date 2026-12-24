import { Type } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { MagicLinkOAuthParamsDto } from './magic-link-oauth-params.dto';

/**
 * Body for POST /v1/auth/email/send-magic-link.
 *
 * The SPA (components/MagicLinkAuth.tsx) sends { email, oauthParams? }. A
 * top-level clientId is tolerated and ignored (older callers sent one).
 */
export class SendMagicLinkDto {
  @IsEmail()
  email!: string;

  @IsOptional()
  @IsString()
  clientId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => MagicLinkOAuthParamsDto)
  oauthParams?: MagicLinkOAuthParamsDto;
}

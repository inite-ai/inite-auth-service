import { IsString, MaxLength, MinLength } from 'class-validator';

/** Body for POST /v1/auth/email/verify. */
export class VerifyMagicLinkDto {
  @IsString()
  @MinLength(16)
  @MaxLength(256)
  token!: string;
}

import { IsString, MaxLength, MinLength } from 'class-validator';

/** A code of the authenticator app (6 digits) or a backup code (8 characters). */
export class SecondStepDto {
  @IsString()
  @MinLength(6)
  @MaxLength(16)
  code!: string;
}

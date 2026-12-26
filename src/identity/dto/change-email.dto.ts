import { Transform } from 'class-transformer';
import { IsEmail, IsString } from 'class-validator';
import { normaliseEmail } from '../../common/email-identity';

/** Request an email change; requires the current password. */
export class ChangeEmailDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? normaliseEmail(value) : value))
  @IsEmail()
  newEmail!: string;

  @IsString()
  password!: string;
}

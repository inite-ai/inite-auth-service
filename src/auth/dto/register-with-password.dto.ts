import { IsEmail, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PERSON_NAME_MAX } from '../../email/mail-text';

/**
 * What a name typed at sign-up may consist of: letters and digits of any
 * script, spaces and the punctuation names carry. No angle brackets, colons,
 * slashes or control characters, so a name is never markup or a link
 * wherever it is shown later. (`+` and `_` are allowed because the sign-up
 * form falls back to the local part of the address.)
 */
export const PERSON_NAME_PATTERN = /^[\p{L}\p{M}\p{N} .,'’()_+-]+$/u;

/**
 * Body for POST /v1/auth/password/register.
 *
 * Frontend (components/PasswordAuth.tsx) sends { email, password, name }
 * on register; name is optional on the wire.
 */
export class RegisterWithPasswordDto {
  @IsEmail()
  email!: string;

  @IsString()
  password!: string;

  @IsOptional()
  @IsString()
  @MaxLength(PERSON_NAME_MAX)
  @Matches(PERSON_NAME_PATTERN, { message: 'name may contain letters, digits, spaces and . , \' ( ) _ + - only' })
  name?: string;
}

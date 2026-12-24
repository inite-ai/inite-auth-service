import { IsEmail, IsString } from 'class-validator';

/**
 * Body for POST /v1/auth/password/login.
 *
 * The SPA (components/PasswordAuth.tsx) sends exactly { email, password }.
 */
export class LoginWithPasswordDto {
  @IsEmail()
  email!: string;

  @IsString()
  password!: string;
}

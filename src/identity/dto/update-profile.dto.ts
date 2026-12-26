import { IsIn, IsOptional, IsString } from 'class-validator';
import { SUPPORTED_LOCALES, type Locale } from '../../common/locale';

/** Partial profile update. All fields optional. */
export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  avatarUrl?: string;

  @IsOptional()
  @IsString()
  bio?: string;

  @IsOptional()
  @IsString()
  location?: string;

  @IsOptional()
  @IsString()
  profession?: string;

  /** The language of the account's mail: the person's own choice (common/locale.ts). */
  @IsOptional()
  @IsIn(SUPPORTED_LOCALES)
  locale?: Locale;
}

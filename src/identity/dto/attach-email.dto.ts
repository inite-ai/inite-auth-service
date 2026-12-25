import { Transform } from 'class-transformer';
import { IsEmail, MaxLength } from 'class-validator';

/** The address an account that has none asks to add. */
export class AttachEmailDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

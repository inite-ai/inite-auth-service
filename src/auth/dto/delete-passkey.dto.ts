import { IsUUID } from 'class-validator';

/** Body for POST /v1/auth/passkey/delete. */
export class DeletePasskeyDto {
  @IsUUID()
  passkeyId!: string;
}

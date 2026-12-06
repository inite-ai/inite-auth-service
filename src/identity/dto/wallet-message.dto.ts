import { IsOptional, IsString } from 'class-validator';

/** Request a SIWE / TON challenge message to sign for wallet linking. */
export class WalletMessageDto {
  @IsString()
  address!: string;

  /** Accepted for older clients and not used: the server mints the nonce. */
  @IsOptional()
  @IsString()
  nonce?: string;
}

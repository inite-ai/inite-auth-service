import { IsOptional, IsString, MaxLength } from 'class-validator';

/** Link a blockchain wallet (EVM SIWE or TON). `publicKey` is TON-only. */
export class LinkWalletDto {
  @IsString()
  address!: string;

  /**
   * Not stored: an EVM link records the chain its signed message names.
   * Read only to send a TON wallet to its own route.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  chain?: string;

  @IsString()
  @MaxLength(2000)
  message!: string;

  @IsString()
  @MaxLength(20000)
  signature!: string;

  @IsOptional()
  @IsString()
  publicKey?: string;
}

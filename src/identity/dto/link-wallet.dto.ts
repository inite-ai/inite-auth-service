import { IsOptional, IsString, MaxLength } from 'class-validator';

/** Link a blockchain wallet (EVM SIWE or TON). `publicKey` is TON-only. */
export class LinkWalletDto {
  @IsString()
  address!: string;

  @IsString()
  chain!: string;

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

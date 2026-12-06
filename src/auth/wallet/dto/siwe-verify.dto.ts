import { IsString, MaxLength } from 'class-validator';

/** Verify a signed EIP-4361 challenge. */
export class SiweVerifyDto {
  @IsString()
  @MaxLength(2000)
  message!: string;

  @IsString()
  @MaxLength(20000)
  signature!: string;
}

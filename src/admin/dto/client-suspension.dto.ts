import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/**
 * The client is named in the body, not the path: a metadata-document
 * client's id is an https URL, and an encoded slash in a path does not
 * survive every proxy.
 */
export class ClientSuspensionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  clientId!: string;

  /** Why, in the operator's words: kept on the row and in the audit trail. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;
}

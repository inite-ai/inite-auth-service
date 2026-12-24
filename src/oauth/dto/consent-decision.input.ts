import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class ConsentDecisionInput {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  ticket!: string;

  @IsIn(['approve', 'deny'])
  decision!: 'approve' | 'deny';
}

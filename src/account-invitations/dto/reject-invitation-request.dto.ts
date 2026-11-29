import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { trimString } from '../../common/transforms/trim-string.transform';

export const REVIEW_NOTE_MAX_LENGTH = 500;

/** Why the approver turned the request down; shown to the requester and audited. */
export class RejectInvitationRequestDto {
  @ApiProperty({ maxLength: REVIEW_NOTE_MAX_LENGTH })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(REVIEW_NOTE_MAX_LENGTH)
  reason!: string;
}

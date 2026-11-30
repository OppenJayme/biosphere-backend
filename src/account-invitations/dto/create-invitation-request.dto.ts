import { ApiProperty } from '@nestjs/swagger';
import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsString,
  MaxLength,
} from 'class-validator';
import { trimString } from '../../common/transforms/trim-string.transform';
import type { UserRole } from '../../auth/types/auth.types';

export const INVITABLE_ROLES = ['CURATOR', 'DEVELOPER'] as const;

// Email addresses are matched case-insensitively, so store them lowercased.
function normalizeEmail({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim().toLowerCase() : value;
}

/** A request to invite a new account; it waits for the other role's approval. */
export class CreateInvitationRequestDto {
  @ApiProperty({ example: 'jdelacruz@usc.edu.ph', maxLength: 255 })
  @Transform(normalizeEmail)
  @IsEmail()
  @MaxLength(255)
  email!: string;

  @ApiProperty({ example: 'Juan dela Cruz', maxLength: 255 })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fullName!: string;

  @ApiProperty({
    enum: INVITABLE_ROLES,
    description: 'Curators may only request CURATOR accounts.',
  })
  @IsIn(INVITABLE_ROLES)
  role!: UserRole;
}

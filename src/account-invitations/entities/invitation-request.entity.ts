import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const INVITATION_REQUEST_STATUSES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
] as const;
export type InvitationRequestStatus =
  (typeof INVITATION_REQUEST_STATUSES)[number];

const ROLES = ['CURATOR', 'DEVELOPER'] as const;

export class InvitationRequestPerson {
  @ApiProperty({ format: 'uuid', description: 'public.user_account.id' })
  id!: string;

  @ApiProperty()
  fullName!: string;

  @ApiProperty({ enum: ROLES })
  role!: (typeof ROLES)[number];
}

/** One invitation request as the curator Users page and the Developer interface show it. */
export class InvitationRequestEntity {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  fullName!: string;

  @ApiProperty({ enum: ROLES, description: 'Role the new account gets' })
  role!: (typeof ROLES)[number];

  @ApiProperty({ enum: INVITATION_REQUEST_STATUSES })
  status!: InvitationRequestStatus;

  @ApiProperty({
    enum: ROLES,
    description: 'Role that must approve: the other role from the requester',
  })
  approverRole!: (typeof ROLES)[number];

  @ApiProperty({ type: InvitationRequestPerson })
  requestedBy!: InvitationRequestPerson;

  @ApiPropertyOptional({ type: InvitationRequestPerson, nullable: true })
  reviewedBy!: InvitationRequestPerson | null;

  @ApiPropertyOptional({ nullable: true, type: Date })
  reviewedAt!: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Rejection reason, or why no review was needed',
  })
  reviewNote!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'uuid' })
  createdAccountId!: string | null;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty({
    description: 'The caller may approve or reject this request',
  })
  canReview!: boolean;

  @ApiProperty({ description: 'The caller may cancel this request' })
  canCancel!: boolean;
}

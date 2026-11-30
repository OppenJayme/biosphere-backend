import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const INVITATION_REQUEST_STATUSES = [
  'PENDING',
  'PROVISIONING',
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

  @ApiProperty({
    description:
      'The single first-curator invitation sent before any curator existed',
  })
  bootstrap!: boolean;

  @ApiProperty({
    description:
      'PROVISIONING and older than the in-flight window: the outcome is unconfirmed and needs a status check',
  })
  needsCheck!: boolean;

  @ApiProperty({
    description: 'The caller may run the status check (reconcile) now',
  })
  canReconcile!: boolean;
}

export class InvitationRequestCounts {
  @ApiProperty({ description: 'Requests the caller can act on now' })
  needsAction!: number;

  @ApiProperty({ description: 'PENDING or PROVISIONING' })
  open!: number;

  @ApiProperty({ description: 'APPROVED, REJECTED or CANCELLED' })
  decided!: number;

  @ApiProperty()
  all!: number;
}

/** One page of a server-side filtered list, with counts for every filter. */
export class InvitationRequestPage {
  @ApiProperty({ type: InvitationRequestEntity, isArray: true })
  items!: InvitationRequestEntity[];

  @ApiProperty({ description: 'Requests matching the chosen view' })
  total!: number;

  @ApiProperty()
  page!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty({ type: InvitationRequestCounts })
  counts!: InvitationRequestCounts;

  @ApiProperty({
    description:
      "True only for the Developer while the one-time first-curator invitation is still available: the next curator invitation would be sent without review. The frontend's wording follows this instead of guessing.",
  })
  bootstrapAvailable!: boolean;
}

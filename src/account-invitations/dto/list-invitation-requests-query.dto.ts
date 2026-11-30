import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

/**
 * Which requests to list. Filtering, counting and paging all happen in the
 * database, so an old open request is never hidden behind newer ones.
 * - needs-action: what the caller can approve, reject or check now
 * - open: every request still waiting or being sent
 * - decided: approved, rejected or cancelled
 * - all: everything
 */
export const INVITATION_REQUEST_VIEWS = [
  'needs-action',
  'open',
  'decided',
  'all',
] as const;
export type InvitationRequestView = (typeof INVITATION_REQUEST_VIEWS)[number];

export const INVITATION_PAGE_MAX = 50;

export class ListInvitationRequestsQueryDto {
  @ApiPropertyOptional({ enum: INVITATION_REQUEST_VIEWS, default: 'open' })
  @IsOptional()
  @IsIn(INVITATION_REQUEST_VIEWS)
  view?: InvitationRequestView;

  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 100000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page?: number;

  @ApiPropertyOptional({
    default: 10,
    minimum: 1,
    maximum: INVITATION_PAGE_MAX,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(INVITATION_PAGE_MAX)
  limit?: number;
}

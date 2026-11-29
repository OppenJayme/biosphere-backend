/** Invitation requests and their approval by the other role (curator ↔ Developer). */

import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { AuthenticatedUser } from '../auth/types/auth.types';
import { AccountInvitationsService } from './account-invitations.service';
import { CreateInvitationRequestDto } from './dto/create-invitation-request.dto';
import { RejectInvitationRequestDto } from './dto/reject-invitation-request.dto';
import {
  INVITATION_REQUEST_STATUSES,
  InvitationRequestEntity,
  type InvitationRequestStatus,
} from './entities/invitation-request.entity';

@ApiTags('account-invitations')
@Roles('CURATOR', 'DEVELOPER')
@Controller('account-invitations')
export class AccountInvitationsController {
  constructor(private readonly service: AccountInvitationsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List invitation requests, newest first' })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: INVITATION_REQUEST_STATUSES,
  })
  @ApiOkResponse({ type: InvitationRequestEntity, isArray: true })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query(
      'status',
      new ParseEnumPipe(
        Object.fromEntries(INVITATION_REQUEST_STATUSES.map((s) => [s, s])),
        { optional: true },
      ),
    )
    status?: InvitationRequestStatus,
  ): Promise<InvitationRequestEntity[]> {
    return this.service.list(user, status);
  }

  @Post()
  @ApiOperation({
    summary:
      'Request an invitation. It waits for the other role to approve; no email is sent yet (REQ-4.1-07, REQ-4.2-02)',
  })
  @ApiCreatedResponse({ type: InvitationRequestEntity })
  @ApiConflictResponse({
    description: 'The email already has an account or a pending request',
  })
  @ApiForbiddenResponse({ description: 'Curators may only request curators' })
  create(
    @Body() dto: CreateInvitationRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<InvitationRequestEntity> {
    return this.service.create(dto, user);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Approve a request from the other role: creates the account and emails the password-setup link',
  })
  @ApiOkResponse({ type: InvitationRequestEntity })
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<InvitationRequestEntity> {
    return this.service.approve(id, user);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject a request with a reason; no email is sent' })
  @ApiOkResponse({ type: InvitationRequestEntity })
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectInvitationRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<InvitationRequestEntity> {
    return this.service.reject(id, dto, user);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'The requester withdraws their pending request' })
  @ApiOkResponse({ type: InvitationRequestEntity })
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<InvitationRequestEntity> {
    return this.service.cancel(id, user);
  }
}

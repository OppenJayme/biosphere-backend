/** Invitation requests and their approval by the other role (curator ↔ Developer). */

import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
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
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { AuthenticatedUser } from '../auth/types/auth.types';
import { AccountInvitationsService } from './account-invitations.service';
import { CreateInvitationRequestDto } from './dto/create-invitation-request.dto';
import { RejectInvitationRequestDto } from './dto/reject-invitation-request.dto';
import { ListInvitationRequestsQueryDto } from './dto/list-invitation-requests-query.dto';
import {
  InvitationRequestEntity,
  InvitationRequestPage,
} from './entities/invitation-request.entity';

@ApiTags('account-invitations')
@Roles('CURATOR', 'DEVELOPER')
@Controller('account-invitations')
export class AccountInvitationsController {
  constructor(private readonly service: AccountInvitationsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'One page of invitation requests for a view, newest first, with counts for every view (filtered in the database)',
  })
  @ApiOkResponse({ type: InvitationRequestPage })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListInvitationRequestsQueryDto,
  ): Promise<InvitationRequestPage> {
    return this.service.list(user, query);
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

  @Post(':id/reconcile')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Check status: settle a request whose approval outcome was not confirmed, against Supabase Auth',
  })
  @ApiOkResponse({ type: InvitationRequestEntity })
  reconcile(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<InvitationRequestEntity> {
    return this.service.reconcile(id, user);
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

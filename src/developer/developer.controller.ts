import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { AuthenticatedUser } from '../auth/types/auth.types';
import { DeveloperService } from './developer.service';
import { UpdateCuratorStatusDto } from './dto/update-curator-status.dto';
import { HandOverCuratorDto } from './dto/hand-over-curator.dto';
import { CreateArAssetDto } from './dto/create-ar-asset.dto';
import { UpdateArAssetDto } from './dto/update-ar-asset.dto';
import { ActivateArAssetDto } from './dto/activate-ar-asset.dto';
import {
  DEVELOPER_AUDIT_SCOPE,
  MAX_AR_ASSET_SIZE_BYTES,
} from './developer.constants';
import { AuditService } from '../audit/audit.service';
import { ListAuditLogsQueryDto } from '../audit/dto/list-audit-logs-query.dto';

@Roles('DEVELOPER')
@Controller('developer')
export class DeveloperController {
  constructor(
    private readonly developerService: DeveloperService,
    private readonly auditService: AuditService,
  ) {}

  // ---- Audit log, read-only (developer, invitation and auth entries) ----

  @Get('audit-logs')
  listAuditLogs(@Query() query: ListAuditLogsQueryDto) {
    return this.auditService.findAll(query, DEVELOPER_AUDIT_SCOPE);
  }

  @Get('audit-logs/:id')
  getAuditLog(@Param('id', ParseUUIDPipe) id: string) {
    return this.auditService.findOne(id, DEVELOPER_AUDIT_SCOPE);
  }

  @Get('curators')
  listCurators() {
    return this.developerService.listCuratorAccounts();
  }

  // Emails a new password-setup link while the invitation is still pending.
  @Post('curators/:id/resend-invitation')
  @HttpCode(HttpStatus.OK)
  resendCuratorInvite(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.developerService.resendCuratorInvite(id, user.id);
  }

  @Patch('curators/:id/status')
  updateCuratorStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCuratorStatusDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.developerService.updateCuratorStatus(id, dto, user.id);
  }

  // Curator handover (REQ-4.1-09): deactivates the outgoing curator once
  // their successor has their own active, signed-in account.
  @Post('curators/handover')
  @HttpCode(HttpStatus.OK)
  handOverCurator(
    @Body() dto: HandOverCuratorDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.developerService.handOverCurator(dto, user.id);
  }

  // ---- AR asset deployment (REQ-4.2-04, REQ-4.2-05) ----

  // Curator-approved exhibits the developer can deploy AR assets to
  // (REQ-4.13-03), plus any exhibit that still holds assets, for cleanup.
  @Get('ar-exhibits')
  listArExhibits() {
    return this.developerService.listArExhibits();
  }

  @Post('ar-assets')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_AR_ASSET_SIZE_BYTES } }),
  )
  createArAsset(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: CreateArAssetDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.developerService.createArAsset(file, dto, user.id);
  }

  @Patch('ar-assets/:id')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_AR_ASSET_SIZE_BYTES } }),
  )
  updateArAsset(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: UpdateArAssetDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.developerService.updateArAsset(id, file, dto, user.id);
  }

  @Patch('ar-assets/:id/activate')
  activateArAsset(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ActivateArAssetDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.developerService.setArAssetEnabled(
      id,
      true,
      user.id,
      dto.authorizationReference,
    );
  }

  @Patch('ar-assets/:id/deactivate')
  deactivateArAsset(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.developerService.setArAssetEnabled(id, false, user.id);
  }

  @Delete('ar-assets/:id')
  removeArAsset(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.developerService.removeArAsset(id, user.id);
  }
}

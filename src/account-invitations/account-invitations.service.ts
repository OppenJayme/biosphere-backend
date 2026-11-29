import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SUPABASE_CLIENT } from '../supabase/supabase.constants';
import { authUsersPastInvite } from '../auth/onboarding';
import type { AuthenticatedUser, UserRole } from '../auth/types/auth.types';
import type { CreateInvitationRequestDto } from './dto/create-invitation-request.dto';
import type { RejectInvitationRequestDto } from './dto/reject-invitation-request.dto';
import type {
  InvitationRequestEntity,
  InvitationRequestStatus,
} from './entities/invitation-request.entity';
import { ACCOUNT_EXISTS, provisionInvitedAccount } from './provision-account';

export const REQUEST_INVITATION_ACTION = 'REQUEST_INVITATION';
export const APPROVE_INVITATION_ACTION = 'APPROVE_INVITATION';
export const REJECT_INVITATION_ACTION = 'REJECT_INVITATION';
export const CANCEL_INVITATION_ACTION = 'CANCEL_INVITATION';

const MODULE = 'account-invitations';
const RECORD_TYPE = 'account_invitation_request';
const LIST_LIMIT = 100;

// Recorded on a request that was sent without review because nobody in the
// approving role could have reviewed it (see create()).
export const BOOTSTRAP_NOTE =
  'Sent without review: no active curator existed yet to approve the first curator account.';

const PERSON_SELECT = {
  id: true,
  full_name: true,
  role: true,
} satisfies Prisma.user_accountSelect;

const REQUEST_SELECT = {
  id: true,
  email: true,
  full_name: true,
  role: true,
  status: true,
  requested_by: true,
  approver_role: true,
  reviewed_at: true,
  review_note: true,
  created_account_id: true,
  created_at: true,
  requester: { select: PERSON_SELECT },
  reviewer: { select: PERSON_SELECT },
} satisfies Prisma.account_invitation_requestSelect;

type RequestRecord = Prisma.account_invitation_requestGetPayload<{
  select: typeof REQUEST_SELECT;
}>;

type AuditResult = 'SUCCESS' | 'FAILED' | 'DENIED';

/** The other role: a curator's request needs a Developer, and the reverse. */
export function approverRoleFor(requesterRole: UserRole): UserRole {
  return requesterRole === 'CURATOR' ? 'DEVELOPER' : 'CURATOR';
}

/**
 * Invitation approval (panel recommendation, 2026-11-29). An invitation is
 * first stored as a request. Only when a person in the other role approves
 * it is the account created and the password-setup email sent, so every new
 * account has a second person as witness. A rejected or cancelled request
 * never reaches the invitee. Every step is audited (REQ-4.1-11).
 */
@Injectable()
export class AccountInvitationsService {
  private readonly logger = new Logger(AccountInvitationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient,
    private readonly config: ConfigService,
  ) {}

  /** Newest first, every status, so both roles see what is waiting and what happened. */
  async list(
    actor: AuthenticatedUser,
    status?: InvitationRequestStatus,
  ): Promise<InvitationRequestEntity[]> {
    const rows = await this.prisma.account_invitation_request.findMany({
      where: status ? { status } : undefined,
      orderBy: { created_at: 'desc' },
      take: LIST_LIMIT,
      select: REQUEST_SELECT,
    });
    return rows.map((row) => this.toEntity(row, actor));
  }

  async create(
    dto: CreateInvitationRequestDto,
    actor: AuthenticatedUser,
  ): Promise<InvitationRequestEntity> {
    const details = {
      email: dto.email,
      fullName: dto.fullName,
      role: dto.role,
    };

    // Curators never create Developer accounts.
    if (actor.role === 'CURATOR' && dto.role !== 'CURATOR') {
      await this.audit(actor, REQUEST_INVITATION_ACTION, 'DENIED', {
        ...details,
        reason: 'Curators may only request curator accounts.',
      });
      throw new ForbiddenException(
        'Curators may only request curator accounts.',
      );
    }

    const existing = await this.prisma.users.findFirst({
      where: { email: { equals: dto.email, mode: 'insensitive' } },
      select: { id: true },
    });
    if (existing) {
      await this.audit(actor, REQUEST_INVITATION_ACTION, 'FAILED', {
        ...details,
        reason: 'Email already belongs to an account.',
      });
      throw new ConflictException(ACCOUNT_EXISTS);
    }

    const approverRole = approverRoleFor(actor.role);

    // First setup: a Developer provisions the first curator while no curator
    // can approve anything yet. Without this the system could never start.
    if (
      actor.role === 'DEVELOPER' &&
      dto.role === 'CURATOR' &&
      !(await this.hasActiveAcceptedCurator())
    ) {
      return this.sendWithoutReview(dto, actor, approverRole);
    }

    let row: RequestRecord;
    try {
      row = await this.prisma.account_invitation_request.create({
        data: {
          email: dto.email,
          full_name: dto.fullName,
          role: dto.role,
          requested_by: actor.accountId,
          approver_role: approverRole,
        },
        select: REQUEST_SELECT,
      });
    } catch (error) {
      const pending =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002';
      await this.audit(actor, REQUEST_INVITATION_ACTION, 'FAILED', {
        ...details,
        reason: pending
          ? 'A request for this email is already waiting for approval.'
          : this.errorMessage(error),
      });
      if (pending) {
        throw new ConflictException(
          'A request for this email address is already waiting for approval.',
        );
      }
      throw error;
    }

    await this.audit(
      actor,
      REQUEST_INVITATION_ACTION,
      'SUCCESS',
      { ...details, approverRole },
      row.id,
    );
    return this.toEntity(row, actor);
  }

  /**
   * The approver confirms the request; the account is created and the email
   * sent. The PENDING → APPROVED claim is conditional, so two approvers
   * cannot both send it. If sending fails the claim is undone and the
   * request stays PENDING for a retry.
   */
  async approve(
    id: string,
    actor: AuthenticatedUser,
  ): Promise<InvitationRequestEntity> {
    const request = await this.findReviewable(
      id,
      actor,
      APPROVE_INVITATION_ACTION,
    );

    const claimed = await this.prisma.account_invitation_request.updateMany({
      where: { id, status: 'PENDING' },
      data: {
        status: 'APPROVED',
        reviewed_by: actor.accountId,
        reviewed_at: new Date(),
        updated_at: new Date(),
      },
    });
    if (claimed.count === 0) {
      await this.audit(
        actor,
        APPROVE_INVITATION_ACTION,
        'FAILED',
        { reason: 'The request was no longer pending.' },
        id,
      );
      throw new ConflictException(
        'This request was already reviewed or cancelled. Reload the list.',
      );
    }

    let accountId: string;
    try {
      const account = await provisionInvitedAccount(
        this.prisma,
        this.supabase,
        this.logger,
        {
          email: request.email,
          fullName: request.full_name,
          role: request.role,
        },
        this.frontendUrl('/login/accept-invite'),
      );
      accountId = account.id;
    } catch (error) {
      await this.prisma.account_invitation_request.updateMany({
        where: { id, status: 'APPROVED', created_account_id: null },
        data: {
          status: 'PENDING',
          reviewed_by: null,
          reviewed_at: null,
          updated_at: new Date(),
        },
      });
      await this.audit(
        actor,
        APPROVE_INVITATION_ACTION,
        'FAILED',
        { email: request.email, reason: this.errorMessage(error) },
        id,
      );
      throw error;
    }

    const row = await this.prisma.account_invitation_request.update({
      where: { id },
      data: { created_account_id: accountId, updated_at: new Date() },
      select: REQUEST_SELECT,
    });
    await this.audit(
      actor,
      APPROVE_INVITATION_ACTION,
      'SUCCESS',
      {
        email: request.email,
        role: request.role,
        requestedBy: request.requested_by,
        createdAccountId: accountId,
      },
      id,
    );
    return this.toEntity(row, actor);
  }

  /** The approver turns the request down with a reason. No email is sent. */
  async reject(
    id: string,
    dto: RejectInvitationRequestDto,
    actor: AuthenticatedUser,
  ): Promise<InvitationRequestEntity> {
    const request = await this.findReviewable(
      id,
      actor,
      REJECT_INVITATION_ACTION,
    );
    const updated = await this.prisma.account_invitation_request.updateMany({
      where: { id, status: 'PENDING' },
      data: {
        status: 'REJECTED',
        reviewed_by: actor.accountId,
        reviewed_at: new Date(),
        review_note: dto.reason,
        updated_at: new Date(),
      },
    });
    if (updated.count === 0) {
      await this.audit(
        actor,
        REJECT_INVITATION_ACTION,
        'FAILED',
        { reason: 'The request was no longer pending.' },
        id,
      );
      throw new ConflictException(
        'This request was already reviewed or cancelled. Reload the list.',
      );
    }
    await this.audit(
      actor,
      REJECT_INVITATION_ACTION,
      'SUCCESS',
      {
        email: request.email,
        requestedBy: request.requested_by,
        reason: dto.reason,
      },
      id,
    );
    return this.toEntity(await this.findRecord(id), actor);
  }

  /** The requester withdraws their own pending request. */
  async cancel(
    id: string,
    actor: AuthenticatedUser,
  ): Promise<InvitationRequestEntity> {
    const request = await this.prisma.account_invitation_request.findUnique({
      where: { id },
      select: { requested_by: true, status: true, email: true },
    });
    if (!request) throw new NotFoundException('Invitation request not found.');
    if (request.requested_by !== actor.accountId) {
      await this.audit(
        actor,
        CANCEL_INVITATION_ACTION,
        'DENIED',
        { reason: 'Only the requester may cancel a request.' },
        id,
      );
      throw new ForbiddenException(
        'Only the person who made this request can cancel it.',
      );
    }
    const updated = await this.prisma.account_invitation_request.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'CANCELLED', updated_at: new Date() },
    });
    if (updated.count === 0) {
      throw new ConflictException(
        'This request was already reviewed or cancelled. Reload the list.',
      );
    }
    await this.audit(
      actor,
      CANCEL_INVITATION_ACTION,
      'SUCCESS',
      { email: request.email },
      id,
    );
    return this.toEntity(await this.findRecord(id), actor);
  }

  /** Loads a request and refuses anyone who may not review it. */
  private async findReviewable(
    id: string,
    actor: AuthenticatedUser,
    action: string,
  ): Promise<RequestRecord> {
    const request = await this.prisma.account_invitation_request.findUnique({
      where: { id },
      select: REQUEST_SELECT,
    });
    if (!request) throw new NotFoundException('Invitation request not found.');

    let refusal: string | null = null;
    if (request.requested_by === actor.accountId) {
      refusal = 'You cannot review your own request.';
    } else if (request.approver_role !== actor.role) {
      refusal =
        request.approver_role === 'DEVELOPER'
          ? 'A curator’s request must be reviewed by the Developer.'
          : 'A Developer’s request must be reviewed by a curator.';
    }
    if (refusal) {
      await this.audit(actor, action, 'DENIED', { reason: refusal }, id);
      throw new ForbiddenException(refusal);
    }
    if (request.status !== 'PENDING') {
      await this.audit(
        actor,
        action,
        'FAILED',
        { reason: `The request is ${request.status}.` },
        id,
      );
      throw new ConflictException(
        'This request was already reviewed or cancelled. Reload the list.',
      );
    }
    return request;
  }

  private async sendWithoutReview(
    dto: CreateInvitationRequestDto,
    actor: AuthenticatedUser,
    approverRole: UserRole,
  ): Promise<InvitationRequestEntity> {
    const details = {
      email: dto.email,
      fullName: dto.fullName,
      role: dto.role,
    };
    let accountId: string;
    try {
      const account = await provisionInvitedAccount(
        this.prisma,
        this.supabase,
        this.logger,
        dto,
        this.frontendUrl('/login/accept-invite'),
      );
      accountId = account.id;
    } catch (error) {
      await this.audit(actor, REQUEST_INVITATION_ACTION, 'FAILED', {
        ...details,
        bootstrap: true,
        reason: this.errorMessage(error),
      });
      throw error;
    }

    const row = await this.prisma.account_invitation_request.create({
      data: {
        email: dto.email,
        full_name: dto.fullName,
        role: dto.role,
        status: 'APPROVED',
        requested_by: actor.accountId,
        approver_role: approverRole,
        review_note: BOOTSTRAP_NOTE,
        created_account_id: accountId,
      },
      select: REQUEST_SELECT,
    });
    await this.audit(
      actor,
      REQUEST_INVITATION_ACTION,
      'SUCCESS',
      { ...details, bootstrap: true, createdAccountId: accountId },
      row.id,
    );
    return this.toEntity(row, actor);
  }

  /** A curator who could approve: active and past their own invitation. */
  private async hasActiveAcceptedCurator(): Promise<boolean> {
    const curators = await this.prisma.user_account.findMany({
      where: { role: 'CURATOR', status: 'ACTIVE' },
      select: { auth_user_id: true },
    });
    const accepted = await authUsersPastInvite(
      this.prisma,
      curators.map((curator) => curator.auth_user_id),
    );
    return accepted.size > 0;
  }

  private findRecord(id: string) {
    return this.prisma.account_invitation_request.findUniqueOrThrow({
      where: { id },
      select: REQUEST_SELECT,
    });
  }

  // A failed audit write is logged, never allowed to change the outcome.
  private async audit(
    actor: AuthenticatedUser,
    action: string,
    status: AuditResult,
    details: Prisma.InputJsonObject,
    affectedRecordId?: string,
  ) {
    try {
      await this.prisma.audit_log.create({
        data: {
          user_id: actor.accountId,
          affected_record_id: affectedRecordId,
          affected_record_type: RECORD_TYPE,
          action,
          module: MODULE,
          status,
          details,
        },
      });
    } catch (error) {
      this.logger.error(
        `Could not record ${action} (${status}) in the audit log.`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private frontendUrl(path: string) {
    const base = this.config
      .getOrThrow<string>('FRONTEND_URL')
      .replace(/\/+$/, '');
    return `${base}${path}`;
  }

  private errorMessage(error: unknown): string {
    if (error instanceof HttpException) return error.message;
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      return `${error.code}: ${error.message}`;
    }
    return error instanceof Error ? error.message : 'Unknown error';
  }

  private toEntity(
    row: RequestRecord,
    actor: AuthenticatedUser,
  ): InvitationRequestEntity {
    const pending = row.status === 'PENDING';
    const own = row.requested_by === actor.accountId;
    return {
      id: row.id,
      email: row.email,
      fullName: row.full_name,
      role: row.role,
      status: row.status,
      approverRole: row.approver_role,
      requestedBy: {
        id: row.requester.id,
        fullName: row.requester.full_name,
        role: row.requester.role,
      },
      reviewedBy: row.reviewer
        ? {
            id: row.reviewer.id,
            fullName: row.reviewer.full_name,
            role: row.reviewer.role,
          }
        : null,
      reviewedAt: row.reviewed_at,
      reviewNote: row.review_note,
      createdAccountId: row.created_account_id,
      createdAt: row.created_at,
      canReview: pending && !own && row.approver_role === actor.role,
      canCancel: pending && own,
    };
  }
}

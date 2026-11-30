import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Prisma, type user_account } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SUPABASE_CLIENT } from '../supabase/supabase.constants';
import type { AuthenticatedUser, UserRole } from '../auth/types/auth.types';
import type { CreateInvitationRequestDto } from './dto/create-invitation-request.dto';
import type { RejectInvitationRequestDto } from './dto/reject-invitation-request.dto';
import type {
  InvitationRequestView,
  ListInvitationRequestsQueryDto,
} from './dto/list-invitation-requests-query.dto';
import type {
  InvitationRequestEntity,
  InvitationRequestPage,
} from './entities/invitation-request.entity';
import {
  ACCOUNT_EXISTS,
  ProvisioningError,
  UNCONFIRMED_MESSAGE,
  provisionInvitedAccount,
} from './provision-account';

export const REQUEST_INVITATION_ACTION = 'REQUEST_INVITATION';
export const APPROVE_INVITATION_ACTION = 'APPROVE_INVITATION';
export const REJECT_INVITATION_ACTION = 'REJECT_INVITATION';
export const CANCEL_INVITATION_ACTION = 'CANCEL_INVITATION';
export const RECONCILE_INVITATION_ACTION = 'RECONCILE_INVITATION';

const MODULE = 'account-invitations';
const RECORD_TYPE = 'account_invitation_request';
const DEFAULT_PAGE_SIZE = 10;

/**
 * How long an approval may still be running. A PROVISIONING request younger
 * than this is treated as in flight, so a status check cannot race it; an
 * older one has an unconfirmed outcome and may be checked.
 */
export const IN_FLIGHT_MS = 2 * 60 * 1000;

// Recorded on the single bootstrap invitation (see createBootstrap()).
export const BOOTSTRAP_NOTE =
  'Sent without review: the system had never had a curator to approve the first curator account.';

/**
 * Tells the frontend whether a failure is safe to retry.
 * - NOT_SENT: nothing was created and the request is back to waiting
 * - UNCONFIRMED: an invitation may exist; check the request's status first
 */
export type FailureOutcome = 'NOT_SENT' | 'UNCONFIRMED';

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
  provisioning_started_at: true,
  bootstrap: true,
  // status is read for the approval-time recheck of the requester.
  requester: { select: { ...PERSON_SELECT, status: true } },
  reviewer: { select: PERSON_SELECT },
} satisfies Prisma.account_invitation_requestSelect;

type RequestRecord = Prisma.account_invitation_requestGetPayload<{
  select: typeof REQUEST_SELECT;
}>;

type AuditResult = 'SUCCESS' | 'FAILED' | 'DENIED';

const OPEN_STATUSES = ['PENDING', 'PROVISIONING'] as const;
const DECIDED_STATUSES = ['APPROVED', 'REJECTED', 'CANCELLED'] as const;

/** The other role: a curator's request needs a Developer, and the reverse. */
export function approverRoleFor(requesterRole: UserRole): UserRole {
  return requesterRole === 'CURATOR' ? 'DEVELOPER' : 'CURATOR';
}

/** Adds the retry-safety outcome to an error's JSON body. */
export function withOutcome(
  error: HttpException,
  outcome: FailureOutcome,
): HttpException {
  const response = error.getResponse();
  const body = typeof response === 'string' ? { message: response } : response;
  return new HttpException(
    { ...body, statusCode: error.getStatus(), outcome },
    error.getStatus(),
  );
}

function unconfirmed(message = UNCONFIRMED_MESSAGE): HttpException {
  return withOutcome(new InternalServerErrorException(message), 'UNCONFIRMED');
}

/**
 * Invitation approval (panel recommendation, 2026-11-29). An invitation is
 * first stored as a request. Only when a person in the other role approves
 * it is the account created and the password-setup email sent, so every new
 * account has a second person as witness. A rejected or cancelled request
 * never reaches the invitee. Every step is audited (REQ-4.1-11).
 *
 * Approval is recoverable (PR review, 2026-11-30): the request is claimed as
 * PROVISIONING before anything is created and only leaves that state once the
 * outcome is confirmed. When it cannot be confirmed (lost link write, cleanup
 * that failed, a provider call that broke mid-way) the request stays
 * PROVISIONING and reconcile() settles it against Supabase Auth.
 */
@Injectable()
export class AccountInvitationsService {
  private readonly logger = new Logger(AccountInvitationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient,
    private readonly config: ConfigService,
  ) {}

  /**
   * One page of the chosen view, newest first, with counts for every view.
   * Everything is filtered and counted in the database.
   */
  async list(
    actor: AuthenticatedUser,
    query: ListInvitationRequestsQueryDto = {},
  ): Promise<InvitationRequestPage> {
    const view = query.view ?? 'open';
    const page = query.page ?? 1;
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const now = new Date();
    const requests = this.prisma.account_invitation_request;

    const [items, total, needsAction, open, decided, all, bootstrapAvailable] =
      await Promise.all([
        requests.findMany({
          where: this.viewWhere(view, actor, now),
          orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * limit,
          take: limit,
          select: REQUEST_SELECT,
        }),
        requests.count({ where: this.viewWhere(view, actor, now) }),
        requests.count({ where: this.viewWhere('needs-action', actor, now) }),
        requests.count({ where: this.viewWhere('open', actor, now) }),
        requests.count({ where: this.viewWhere('decided', actor, now) }),
        requests.count(),
        this.bootstrapOpenFor(actor),
      ]);

    return {
      items: items.map((row) => this.toEntity(row, actor, now)),
      total,
      page,
      limit,
      counts: { needsAction, open, decided, all },
      bootstrapAvailable,
    };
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

    if (await this.bootstrapAvailable(actor, dto)) {
      return this.createBootstrap(dto, actor);
    }

    const approverRole = approverRoleFor(actor.role);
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
      const open = this.isUniqueViolation(error);
      await this.audit(actor, REQUEST_INVITATION_ACTION, 'FAILED', {
        ...details,
        reason: open
          ? 'A request for this email is already open.'
          : this.errorMessage(error),
      });
      if (open) {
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
   * The approver confirms the request. It is claimed as PROVISIONING first,
   * so two approvers cannot both send it, and only becomes APPROVED once the
   * account exists and is linked. A failure that left nothing behind returns
   * the request to PENDING (NOT_SENT); anything less certain keeps it
   * PROVISIONING for reconcile() (UNCONFIRMED).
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
    if (!this.requesterStillValid(request)) {
      await this.cancelForInactiveRequester(request, actor);
    }

    const startedAt = new Date();
    // The requester check is repeated inside the claim, so a deactivation
    // between the check above and this write still stops the email.
    const claimed = await this.prisma.account_invitation_request.updateMany({
      where: {
        id,
        status: 'PENDING',
        requester: { status: 'ACTIVE', role: request.requester.role },
      },
      data: {
        status: 'PROVISIONING',
        reviewed_by: actor.accountId,
        reviewed_at: startedAt,
        provisioning_started_at: startedAt,
        last_error: null,
        updated_at: startedAt,
      },
    });
    if (claimed.count === 0) {
      await this.audit(
        actor,
        APPROVE_INVITATION_ACTION,
        'FAILED',
        {
          reason:
            'The request was no longer pending, or its requester was deactivated.',
        },
        id,
      );
      throw new ConflictException(
        'This request changed before it could be approved: it was reviewed, cancelled, or its requester was deactivated. Nothing was sent. Reload the list.',
      );
    }

    const account = await this.provisionClaimed(
      request,
      actor,
      APPROVE_INVITATION_ACTION,
      () => this.releaseClaim(id),
    );

    return this.finishProvisioning(
      request,
      account,
      actor,
      APPROVE_INVITATION_ACTION,
      {
        role: request.role,
        requestedBy: request.requested_by,
      },
    );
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
        'This request can no longer be cancelled: it was already reviewed, cancelled or is being sent. Reload the list.',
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

  /**
   * Settles a request whose approval outcome was not confirmed ("Check
   * status"). Supabase Auth is the source of truth:
   * - the account exists → link it and mark the request APPROVED, no new email
   * - a half-created auth user without an account → remove it, then reopen
   * - nothing exists → reopen
   * Reopen means PENDING for a reviewed request, and CANCELLED for the
   * bootstrap request, which frees the single bootstrap slot. Removal that
   * cannot be confirmed leaves the request PROVISIONING.
   */
  async reconcile(
    id: string,
    actor: AuthenticatedUser,
  ): Promise<InvitationRequestEntity> {
    const request = await this.prisma.account_invitation_request.findUnique({
      where: { id },
      select: REQUEST_SELECT,
    });
    if (!request) throw new NotFoundException('Invitation request not found.');

    if (!this.mayReconcile(request, actor)) {
      await this.audit(
        actor,
        RECONCILE_INVITATION_ACTION,
        'DENIED',
        { reason: 'Not allowed to check this request.' },
        id,
      );
      throw new ForbiddenException(
        request.bootstrap
          ? 'Only the Developer who sent the first-curator invitation can check it.'
          : 'Only someone who may approve this request can check its status.',
      );
    }
    if (request.status !== 'PROVISIONING') {
      throw new ConflictException(
        `Nothing to check: this request is already ${request.status.toLowerCase()}. Reload the list.`,
      );
    }
    if (this.inFlight(request, new Date())) {
      throw new ConflictException(
        'This invitation is still being sent. Check its status again in a few minutes.',
      );
    }

    let authUser: { id: string } | null;
    let account: Pick<user_account, 'id'> | null = null;
    try {
      authUser = await this.prisma.users.findFirst({
        where: { email: { equals: request.email, mode: 'insensitive' } },
        select: { id: true },
      });
      if (authUser) {
        account = await this.prisma.user_account.findUnique({
          where: { auth_user_id: authUser.id },
          select: { id: true },
        });
      }
    } catch (error) {
      await this.audit(
        actor,
        RECONCILE_INVITATION_ACTION,
        'FAILED',
        { reason: this.errorMessage(error) },
        id,
      );
      throw new ServiceUnavailableException(
        'The status check could not reach the account records. Nothing was changed. Try again later.',
      );
    }

    if (account) {
      const linked = await this.prisma.account_invitation_request.updateMany({
        where: { id, status: 'PROVISIONING' },
        data: {
          status: 'APPROVED',
          created_account_id: account.id,
          provisioning_started_at: null,
          last_error: null,
          updated_at: new Date(),
        },
      });
      if (linked.count === 0) throw this.changedMeanwhile();
      await this.audit(
        actor,
        RECONCILE_INVITATION_ACTION,
        'SUCCESS',
        {
          result: 'LINKED',
          email: request.email,
          createdAccountId: account.id,
        },
        id,
      );
      return this.toEntity(await this.findRecord(id), actor);
    }

    if (authUser) {
      const removed = await this.removeAuthUser(authUser.id, request.email);
      if (!removed) {
        await this.prisma.account_invitation_request.updateMany({
          where: { id, status: 'PROVISIONING' },
          data: {
            last_error: 'Half-created invitation could not be removed.',
            updated_at: new Date(),
          },
        });
        await this.audit(
          actor,
          RECONCILE_INVITATION_ACTION,
          'FAILED',
          { result: 'CLEANUP_FAILED', email: request.email },
          id,
        );
        throw unconfirmed(
          'A half-created invitation was found but could not be removed. Its link may still work. Try "Check status" again later.',
        );
      }
    }

    const reopened = await this.prisma.account_invitation_request.updateMany({
      where: { id, status: 'PROVISIONING' },
      data: request.bootstrap
        ? {
            status: 'CANCELLED',
            review_note:
              'Not sent: the first-curator invitation could not be completed.',
            provisioning_started_at: null,
            last_error: null,
            updated_at: new Date(),
          }
        : {
            status: 'PENDING',
            reviewed_by: null,
            reviewed_at: null,
            provisioning_started_at: null,
            last_error: null,
            updated_at: new Date(),
          },
    });
    if (reopened.count === 0) throw this.changedMeanwhile();
    await this.audit(
      actor,
      RECONCILE_INVITATION_ACTION,
      'SUCCESS',
      {
        result: authUser ? 'REMOVED_HALF_CREATED' : 'NOTHING_FOUND',
        email: request.email,
        reopenedAs: request.bootstrap ? 'CANCELLED' : 'PENDING',
      },
      id,
    );
    return this.toEntity(await this.findRecord(id), actor);
  }

  // ---------------------------------------------------------------------
  // Bootstrap: the one invitation that needs no reviewer
  // ---------------------------------------------------------------------

  /**
   * A Developer may send one first-curator invitation without review, and
   * only while the system has never had a curator account (any status). Once
   * any curator exists — even inactive — every invitation needs approval.
   * Restoring access when all curators are inactive is not done here: the
   * Developer reactivates a curator through the formally authorized status
   * change (PATCH /developer/curators/:id/status), which records its
   * authorization in the audit log.
   */
  private async bootstrapAvailable(
    actor: AuthenticatedUser,
    dto: CreateInvitationRequestDto,
  ): Promise<boolean> {
    if (dto.role !== 'CURATOR') return false;
    return this.bootstrapOpenFor(actor);
  }

  /** Whether this person's next curator invitation would skip review. */
  private async bootstrapOpenFor(actor: AuthenticatedUser): Promise<boolean> {
    if (actor.role !== 'DEVELOPER') return false;
    const [curators, bootstraps] = await Promise.all([
      this.prisma.user_account.count({ where: { role: 'CURATOR' } }),
      this.prisma.account_invitation_request.count({
        where: { bootstrap: true, status: { not: 'CANCELLED' } },
      }),
    ]);
    return curators === 0 && bootstraps === 0;
  }

  /**
   * The bootstrap row is inserted first, as PROVISIONING. The database allows
   * one bootstrap row that is not CANCELLED, so of two concurrent attempts
   * only one can send anything.
   */
  private async createBootstrap(
    dto: CreateInvitationRequestDto,
    actor: AuthenticatedUser,
  ): Promise<InvitationRequestEntity> {
    const details = {
      email: dto.email,
      fullName: dto.fullName,
      role: dto.role,
      bootstrap: true,
    };
    const startedAt = new Date();
    let row: RequestRecord;
    try {
      row = await this.prisma.account_invitation_request.create({
        data: {
          email: dto.email,
          full_name: dto.fullName,
          role: 'CURATOR',
          status: 'PROVISIONING',
          requested_by: actor.accountId,
          approver_role: 'CURATOR',
          bootstrap: true,
          review_note: BOOTSTRAP_NOTE,
          provisioning_started_at: startedAt,
        },
        select: REQUEST_SELECT,
      });
    } catch (error) {
      if (!this.isUniqueViolation(error)) throw error;
      const raced = await this.prisma.account_invitation_request.count({
        where: { bootstrap: true, status: { not: 'CANCELLED' } },
      });
      await this.audit(actor, REQUEST_INVITATION_ACTION, 'FAILED', {
        ...details,
        reason: raced
          ? 'The single first-curator invitation was already used.'
          : 'A request for this email is already open.',
      });
      throw new ConflictException(
        raced
          ? 'The first-curator invitation was already sent. Further invitations need a curator’s approval. Reload the list.'
          : 'A request for this email address is already waiting for approval.',
      );
    }

    const account = await this.provisionClaimed(
      row,
      actor,
      REQUEST_INVITATION_ACTION,
      () => this.withdrawBootstrap(row.id),
    );
    return this.finishProvisioning(
      row,
      account,
      actor,
      REQUEST_INVITATION_ACTION,
      details,
    );
  }

  // ---------------------------------------------------------------------
  // Shared provisioning steps
  // ---------------------------------------------------------------------

  /**
   * Runs provisioning for a request already marked PROVISIONING. On a
   * failure that left nothing behind, `reopen` returns the request to an
   * open or withdrawn state and the error says NOT_SENT; otherwise the
   * request stays PROVISIONING and the error says UNCONFIRMED.
   */
  private async provisionClaimed(
    request: RequestRecord,
    actor: AuthenticatedUser,
    action: string,
    reopen: () => Promise<boolean>,
  ): Promise<Pick<user_account, 'id'>> {
    try {
      return await provisionInvitedAccount(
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
    } catch (error) {
      const failure =
        error instanceof ProvisioningError
          ? error
          : new ProvisioningError(unconfirmed(), 'UNCONFIRMED');

      if (failure.outcome === 'NOTHING_LEFT' && (await reopen())) {
        await this.audit(
          actor,
          action,
          'FAILED',
          {
            email: request.email,
            outcome: 'NOT_SENT',
            reason: failure.httpError.message,
          },
          request.id,
        );
        throw withOutcome(failure.httpError, 'NOT_SENT');
      }

      await this.markUnconfirmed(request.id, failure.httpError.message);
      await this.audit(
        actor,
        action,
        'FAILED',
        {
          email: request.email,
          outcome: 'UNCONFIRMED',
          reason: failure.httpError.message,
        },
        request.id,
      );
      throw unconfirmed();
    }
  }

  /**
   * Links the new account and marks the request APPROVED. If that write
   * fails, the account exists but the request does not say so: it stays
   * PROVISIONING and the caller hears UNCONFIRMED, never "try again".
   */
  private async finishProvisioning(
    request: RequestRecord,
    account: Pick<user_account, 'id'>,
    actor: AuthenticatedUser,
    action: string,
    details: Prisma.InputJsonObject,
  ): Promise<InvitationRequestEntity> {
    let row: RequestRecord;
    try {
      row = await this.prisma.account_invitation_request.update({
        where: { id: request.id },
        data: {
          status: 'APPROVED',
          created_account_id: account.id,
          provisioning_started_at: null,
          last_error: null,
          updated_at: new Date(),
        },
        select: REQUEST_SELECT,
      });
    } catch (error) {
      this.logger.error(
        `Invitation ${request.id} created account ${account.id} but the request could not be marked approved — reconcile required`,
        error instanceof Error ? error.stack : String(error),
      );
      await this.audit(
        actor,
        action,
        'FAILED',
        {
          email: request.email,
          outcome: 'UNCONFIRMED',
          createdAccountId: account.id,
          reason:
            'The account was created but the request could not be updated.',
        },
        request.id,
      );
      throw unconfirmed();
    }
    await this.audit(
      actor,
      action,
      'SUCCESS',
      { ...details, email: request.email, createdAccountId: account.id },
      request.id,
    );
    return this.toEntity(row, actor);
  }

  /** Back to PENDING after an approval that confirmed nothing was created. */
  private async releaseClaim(id: string): Promise<boolean> {
    try {
      const released = await this.prisma.account_invitation_request.updateMany({
        where: { id, status: 'PROVISIONING', created_account_id: null },
        data: {
          status: 'PENDING',
          reviewed_by: null,
          reviewed_at: null,
          provisioning_started_at: null,
          last_error: null,
          updated_at: new Date(),
        },
      });
      return released.count === 1;
    } catch {
      return false;
    }
  }

  /** A bootstrap that confirmed nothing was created gives its slot back. */
  private async withdrawBootstrap(id: string): Promise<boolean> {
    try {
      const withdrawn = await this.prisma.account_invitation_request.updateMany(
        {
          where: { id, status: 'PROVISIONING', created_account_id: null },
          data: {
            status: 'CANCELLED',
            review_note:
              'Not sent: the first-curator invitation could not be completed.',
            provisioning_started_at: null,
            updated_at: new Date(),
          },
        },
      );
      return withdrawn.count === 1;
    } catch {
      return false;
    }
  }

  private async markUnconfirmed(id: string, reason: string) {
    try {
      await this.prisma.account_invitation_request.updateMany({
        where: { id, status: 'PROVISIONING' },
        data: { last_error: reason.slice(0, 500), updated_at: new Date() },
      });
    } catch (error) {
      this.logger.error(
        `Could not record the unconfirmed outcome of invitation ${id}.`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async removeAuthUser(authUserId: string, email: string) {
    try {
      const { error } = await this.supabase.auth.admin.deleteUser(authUserId);
      if (error) {
        this.logger.error(
          `Could not remove half-created invite ${authUserId} for ${email}: ${error.message}`,
        );
      }
      return !error;
    } catch (error) {
      this.logger.error(
        `Removing half-created invite ${authUserId} for ${email} threw.`,
        error instanceof Error ? error.stack : String(error),
      );
      return false;
    }
  }

  // ---------------------------------------------------------------------
  // Rules and helpers
  // ---------------------------------------------------------------------

  private viewWhere(
    view: InvitationRequestView,
    actor: AuthenticatedUser,
    now: Date,
  ): Prisma.account_invitation_requestWhereInput {
    if (view === 'open') return { status: { in: [...OPEN_STATUSES] } };
    if (view === 'decided') return { status: { in: [...DECIDED_STATUSES] } };
    if (view === 'all') return {};
    const staleBefore = new Date(now.getTime() - IN_FLIGHT_MS);
    const reviewable: Prisma.account_invitation_requestWhereInput = {
      bootstrap: false,
      approver_role: actor.role,
      requested_by: { not: actor.accountId },
    };
    return {
      OR: [
        { ...reviewable, status: 'PENDING' },
        {
          ...reviewable,
          status: 'PROVISIONING',
          provisioning_started_at: { lt: staleBefore },
        },
        {
          bootstrap: true,
          requested_by: actor.accountId,
          status: 'PROVISIONING',
          provisioning_started_at: { lt: staleBefore },
        },
      ],
    };
  }

  private inFlight(request: RequestRecord, now: Date) {
    return (
      request.status === 'PROVISIONING' &&
      request.provisioning_started_at !== null &&
      now.getTime() - request.provisioning_started_at.getTime() < IN_FLIGHT_MS
    );
  }

  private mayReview(request: RequestRecord, actor: AuthenticatedUser) {
    return (
      !request.bootstrap &&
      request.requested_by !== actor.accountId &&
      request.approver_role === actor.role
    );
  }

  private mayReconcile(request: RequestRecord, actor: AuthenticatedUser) {
    return request.bootstrap
      ? request.requested_by === actor.accountId
      : this.mayReview(request, actor);
  }

  /**
   * The person who asked must still be an active account in the role they
   * asked as (review, 2026-11-30). Roles do not change today; the role check
   * keeps the pairing honest if that ever changes.
   */
  private requesterStillValid(request: RequestRecord) {
    return (
      request.requester.status === 'ACTIVE' &&
      approverRoleFor(request.requester.role) === request.approver_role
    );
  }

  /** Withdraws a request whose requester is no longer active; nothing is sent. */
  private async cancelForInactiveRequester(
    request: RequestRecord,
    actor: AuthenticatedUser,
  ): Promise<never> {
    const note =
      'Cancelled automatically: the person who requested it is no longer an active account.';
    await this.prisma.account_invitation_request.updateMany({
      where: { id: request.id, status: 'PENDING' },
      data: { status: 'CANCELLED', review_note: note, updated_at: new Date() },
    });
    await this.audit(
      actor,
      APPROVE_INVITATION_ACTION,
      'DENIED',
      {
        email: request.email,
        requestedBy: request.requested_by,
        reason: note,
        result: 'CANCELLED',
      },
      request.id,
    );
    throw new ConflictException(
      'The person who requested this invitation is no longer active, so the request was cancelled and nothing was sent.',
    );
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
    } else if (request.approver_role !== actor.role || request.bootstrap) {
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
        request.status === 'PROVISIONING'
          ? 'This invitation is being sent or its result is unconfirmed. Use "Check status" instead of approving again.'
          : 'This request was already reviewed or cancelled. Reload the list.',
      );
    }
    return request;
  }

  private changedMeanwhile() {
    return new ConflictException(
      'This request changed while it was being checked. Reload the list.',
    );
  }

  private isUniqueViolation(error: unknown) {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    );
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
    now = new Date(),
  ): InvitationRequestEntity {
    const needsCheck =
      row.status === 'PROVISIONING' && !this.inFlight(row, now);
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
      canReview: row.status === 'PENDING' && this.mayReview(row, actor),
      canCancel:
        row.status === 'PENDING' && row.requested_by === actor.accountId,
      bootstrap: row.bootstrap,
      needsCheck,
      canReconcile: needsCheck && this.mayReconcile(row, actor),
    };
  }
}

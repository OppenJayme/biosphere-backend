import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SUPABASE_CLIENT } from '../supabase/supabase.constants';
import { authUsersPastInvite } from '../auth/onboarding';
import {
  RESEND_CURATOR_INVITE_ACTION,
  resendCuratorInvite,
} from '../auth/invite-resend';
import type { AuthenticatedUser } from '../auth/types/auth.types';
import {
  UserAccountStatus,
  type UserAccountSummary,
} from './entities/user-account-summary.entity';

const USER_ACCOUNT_SELECT = {
  id: true,
  auth_user_id: true,
  full_name: true,
  status: true,
  created_at: true,
  users: {
    select: { email: true, last_sign_in_at: true },
  },
} satisfies Prisma.user_accountSelect;

type UserAccountRecord = Prisma.user_accountGetPayload<{
  select: typeof USER_ACCOUNT_SELECT;
}>;

type AuditResult = 'SUCCESS' | 'FAILED' | 'DENIED';

@Injectable()
export class UserAccountsService {
  private readonly logger = new Logger(UserAccountsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient,
    private readonly config: ConfigService,
  ) {}

  /** Curator accounts only, newest first: developer accounts stay out of curator views. */
  async list(): Promise<UserAccountSummary[]> {
    const rows = await this.prisma.user_account.findMany({
      where: { role: 'CURATOR' },
      orderBy: { created_at: 'desc' },
      select: USER_ACCOUNT_SELECT,
    });
    const pastInvite = await authUsersPastInvite(
      this.prisma,
      rows.map((row) => row.auth_user_id),
    );
    return rows.map((row) =>
      this.toSummary(row, pastInvite.has(row.auth_user_id)),
    );
  }

  /**
   * Emails a new password-setup link to a curator whose invitation is still
   * pending (REQ-4.1-07), for example after the first link expired. Every
   * attempt is audited without invitation secrets (REQ-4.1-11).
   */
  async resendInvite(
    accountId: string,
    actor: AuthenticatedUser,
  ): Promise<UserAccountSummary> {
    let email: string;
    try {
      ({ email } = await resendCuratorInvite(
        this.prisma,
        this.supabase,
        accountId,
        this.frontendUrl('/login/accept-invite'),
      ));
    } catch (error) {
      await this.recordAudit(
        actor,
        RESEND_CURATOR_INVITE_ACTION,
        'FAILED',
        { reason: this.errorMessage(error) },
        accountId,
      );
      throw error;
    }

    await this.recordAudit(
      actor,
      RESEND_CURATOR_INVITE_ACTION,
      'SUCCESS',
      { email },
      accountId,
    );

    const row = await this.prisma.user_account.findUniqueOrThrow({
      where: { id: accountId },
      select: USER_ACCOUNT_SELECT,
    });
    // A resend is only allowed while the invitation is still pending.
    return this.toSummary(row, false);
  }

  private async recordAudit(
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
          affected_record_type: 'user_account',
          action,
          module: 'user-accounts',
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
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      return `${error.code}: ${error.message}`;
    }
    return error instanceof Error ? error.message : 'Unknown error';
  }

  private toSummary(
    row: UserAccountRecord,
    inviteAccepted: boolean,
  ): UserAccountSummary {
    return {
      id: row.id,
      fullName: row.full_name,
      email: row.users.email,
      status: UserAccountStatus[row.status],
      inviteAccepted,
      lastSignInAt: row.users.last_sign_in_at,
      createdAt: row.created_at,
    };
  }
}

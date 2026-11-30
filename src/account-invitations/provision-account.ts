import {
  ConflictException,
  HttpException,
  InternalServerErrorException,
  type Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Prisma, type user_account } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { ONBOARDING_PENDING_KEY } from '../auth/onboarding';
import type { UserRole } from '../auth/types/auth.types';

export const ACCOUNT_EXISTS =
  'An account with this email address already exists.';

const NOT_COMPLETED =
  'The invitation could not be completed and no account was created. Try again.';

/** Shown whenever the outcome cannot be confirmed; never says a retry is safe. */
export const UNCONFIRMED_MESSAGE =
  'We could not confirm whether the invitation was sent. Use "Check status" on the request before trying again.';

export type ProvisionInput = {
  email: string;
  fullName: string;
  role: UserRole;
};

/**
 * What a failed provisioning left behind.
 * - NOTHING_LEFT: no auth user of ours exists (never created, or removed and
 *   the removal was confirmed). Retrying is safe.
 * - UNCONFIRMED: an auth user was created and could not be confirmed removed,
 *   so an invitation may be live. Retrying is not safe until reconciled.
 */
export type ProvisioningOutcome = 'NOTHING_LEFT' | 'UNCONFIRMED';

export class ProvisioningError extends Error {
  constructor(
    readonly httpError: HttpException,
    readonly outcome: ProvisioningOutcome,
    readonly authUserId: string | null = null,
  ) {
    super(httpError.message);
    this.name = 'ProvisioningError';
  }
}

/**
 * Creates the invited account and emails its password-setup link
 * (REQ-4.1-07, REQ-4.2-02). Supabase sends the email, so no password is ever
 * set or sent here (REQ-4.1-17). Runs only once an invitation request has
 * been approved, or for the single bootstrap invitation.
 *
 * Throws ProvisioningError, which says whether anything was left behind; the
 * caller decides whether the request may return to PENDING.
 */
export async function provisionInvitedAccount(
  prisma: PrismaService,
  supabase: SupabaseClient,
  logger: Logger,
  input: ProvisionInput,
  redirectTo: string,
): Promise<user_account> {
  // Checked first because the provider re-invites an unconfirmed user
  // instead of refusing, which would then collide with their account row.
  let existing: { id: string } | null;
  try {
    existing = await prisma.users.findFirst({
      where: { email: { equals: input.email, mode: 'insensitive' } },
      select: { id: true },
    });
  } catch {
    throw new ProvisioningError(
      new ServiceUnavailableException(
        'The account check could not be completed. Nothing was sent. Try again later.',
      ),
      'NOTHING_LEFT',
    );
  }
  if (existing) {
    throw new ProvisioningError(
      new ConflictException(ACCOUNT_EXISTS),
      'NOTHING_LEFT',
    );
  }

  let invite: Awaited<ReturnType<typeof supabase.auth.admin.inviteUserByEmail>>;
  try {
    invite = await supabase.auth.admin.inviteUserByEmail(input.email, {
      data: { role: input.role },
      redirectTo,
    });
  } catch {
    // The call may have reached the provider before failing, so an invitation
    // may exist. Only a check of Supabase Auth can tell.
    throw new ProvisioningError(
      new InternalServerErrorException(UNCONFIRMED_MESSAGE),
      'UNCONFIRMED',
    );
  }
  const { data, error } = invite;
  if (error || !data?.user) {
    // The provider refused, so it created no user.
    const httpError =
      error?.code === 'email_exists' || error?.status === 422
        ? new ConflictException(ACCOUNT_EXISTS)
        : new ServiceUnavailableException(
            'The invitation email could not be sent. Try again later.',
          );
    throw new ProvisioningError(httpError, 'NOTHING_LEFT');
  }
  const authUserId = data.user.id;

  // Only the service key can write app_metadata. The pending flag keeps the
  // invite session out of protected APIs until a password is set.
  let metadataError: unknown = null;
  try {
    ({ error: metadataError } = await supabase.auth.admin.updateUserById(
      authUserId,
      { app_metadata: { role: input.role, [ONBOARDING_PENDING_KEY]: true } },
    ));
  } catch (error) {
    metadataError = error;
  }
  if (metadataError) {
    throw await failAfterInvite(supabase, logger, authUserId, input.email);
  }

  try {
    return await prisma.user_account.create({
      data: {
        auth_user_id: authUserId,
        full_name: input.fullName,
        role: input.role,
        status: 'ACTIVE',
      },
    });
  } catch (insertError) {
    // A unique violation means the auth user already has an account, so it
    // is not this request's half-created invite and must not be removed.
    const duplicate =
      insertError instanceof Prisma.PrismaClientKnownRequestError &&
      insertError.code === 'P2002';
    if (duplicate) {
      throw new ProvisioningError(
        new ConflictException(ACCOUNT_EXISTS),
        'NOTHING_LEFT',
      );
    }
    throw await failAfterInvite(supabase, logger, authUserId, input.email);
  }
}

/** Removes a half-created invite and reports whether the removal was confirmed. */
async function failAfterInvite(
  supabase: SupabaseClient,
  logger: Logger,
  authUserId: string,
  email: string,
): Promise<ProvisioningError> {
  let removed = false;
  try {
    const { error } = await supabase.auth.admin.deleteUser(authUserId);
    removed = !error;
    if (error) {
      logger.error(
        `Invite for ${email} failed and auth user ${authUserId} could not be ` +
          `removed — reconciliation required: ${error.message}`,
      );
    }
  } catch (error) {
    logger.error(
      `Invite for ${email} failed and removing auth user ${authUserId} threw — reconciliation required`,
      error instanceof Error ? error.stack : String(error),
    );
  }
  return new ProvisioningError(
    new InternalServerErrorException(
      removed ? NOT_COMPLETED : UNCONFIRMED_MESSAGE,
    ),
    removed ? 'NOTHING_LEFT' : 'UNCONFIRMED',
    authUserId,
  );
}

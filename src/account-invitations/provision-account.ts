import {
  ConflictException,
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

export type ProvisionInput = {
  email: string;
  fullName: string;
  role: UserRole;
};

/**
 * Creates the invited account and emails its password-setup link
 * (REQ-4.1-07, REQ-4.2-02). Supabase sends the email, so no password is ever
 * set or sent here (REQ-4.1-17). Runs only once an invitation request has
 * been approved. A half-created invite is removed again, so a retry is safe.
 *
 * Throws an HttpException whose message says what happened; the caller
 * audits it.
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
  const existing = await prisma.users.findFirst({
    where: { email: { equals: input.email, mode: 'insensitive' } },
    select: { id: true },
  });
  if (existing) throw new ConflictException(ACCOUNT_EXISTS);

  const { data, error } = await supabase.auth.admin.inviteUserByEmail(
    input.email,
    { data: { role: input.role }, redirectTo },
  );
  if (error || !data?.user) {
    if (error?.code === 'email_exists' || error?.status === 422) {
      throw new ConflictException(ACCOUNT_EXISTS);
    }
    throw new ServiceUnavailableException(
      'The invitation email could not be sent. Try again later.',
    );
  }
  const authUserId = data.user.id;

  // Only the service key can write app_metadata. The pending flag keeps the
  // invite session out of protected APIs until a password is set.
  const { error: metadataError } = await supabase.auth.admin.updateUserById(
    authUserId,
    { app_metadata: { role: input.role, [ONBOARDING_PENDING_KEY]: true } },
  );
  if (metadataError) {
    await rollBackInvite(supabase, logger, authUserId, input.email);
    throw new InternalServerErrorException(NOT_COMPLETED);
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
    if (duplicate) throw new ConflictException(ACCOUNT_EXISTS);
    await rollBackInvite(supabase, logger, authUserId, input.email);
    throw new InternalServerErrorException(NOT_COMPLETED);
  }
}

async function rollBackInvite(
  supabase: SupabaseClient,
  logger: Logger,
  authUserId: string,
  email: string,
) {
  const { error } = await supabase.auth.admin.deleteUser(authUserId);
  if (error) {
    logger.error(
      `Invite for ${email} failed and auth user ${authUserId} could not be ` +
        `removed — manual reconciliation required: ${error.message}`,
    );
  }
}

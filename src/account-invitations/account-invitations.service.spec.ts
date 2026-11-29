import {
  ArgumentMetadata,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/types/auth.types';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import {
  AccountInvitationsService,
  BOOTSTRAP_NOTE,
  approverRoleFor,
} from './account-invitations.service';
import { AccountInvitationsController } from './account-invitations.controller';
import { CreateInvitationRequestDto } from './dto/create-invitation-request.dto';

const curator: AuthenticatedUser = {
  id: 'auth-curator',
  accountId: 'acc-curator',
  email: 'curator@usc.edu.ph',
  role: 'CURATOR',
};
const developer: AuthenticatedUser = {
  id: 'auth-dev',
  accountId: 'acc-dev',
  email: 'dev@usc.edu.ph',
  role: 'DEVELOPER',
};

function requestRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'req-1',
    email: 'new@usc.edu.ph',
    full_name: 'Juan dela Cruz',
    role: 'CURATOR',
    status: 'PENDING',
    requested_by: 'acc-curator',
    approver_role: 'DEVELOPER',
    reviewed_at: null,
    review_note: null,
    created_account_id: null,
    created_at: new Date('2026-11-29T00:00:00.000Z'),
    requester: {
      id: 'acc-curator',
      full_name: 'Maria Santos',
      role: 'CURATOR',
    },
    reviewer: null,
    ...overrides,
  };
}

function build({
  request = requestRow(),
  acceptedCurator = true,
}: {
  request?: ReturnType<typeof requestRow>;
  acceptedCurator?: boolean;
} = {}) {
  const requests = {
    findMany: jest.fn().mockResolvedValue([request]),
    findUnique: jest.fn().mockResolvedValue(request),
    findUniqueOrThrow: jest.fn().mockResolvedValue(request),
    create: jest
      .fn()
      .mockImplementation(({ data }: { data: object }) =>
        Promise.resolve({ ...request, ...data }),
      ),
    update: jest
      .fn()
      .mockImplementation(({ data }: { data: object }) =>
        Promise.resolve({ ...request, status: 'APPROVED', ...data }),
      ),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  const auditCreate = jest.fn().mockResolvedValue({});
  const prisma = {
    account_invitation_request: requests,
    user_account: {
      findMany: jest
        .fn()
        .mockResolvedValue(acceptedCurator ? [{ auth_user_id: 'auth-c' }] : []),
      create: jest.fn().mockResolvedValue({ id: 'acc-new' }),
    },
    users: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest
        .fn()
        .mockResolvedValue(
          acceptedCurator ? [{ id: 'auth-c', raw_app_meta_data: {} }] : [],
        ),
    },
    audit_log: { create: auditCreate },
  };
  const admin = {
    inviteUserByEmail: jest
      .fn()
      .mockResolvedValue({ data: { user: { id: 'auth-new' } }, error: null }),
    updateUserById: jest.fn().mockResolvedValue({ data: {}, error: null }),
    deleteUser: jest.fn().mockResolvedValue({ data: {}, error: null }),
  };
  const config = {
    getOrThrow: jest.fn().mockReturnValue('https://biosphere.test/'),
  } as unknown as ConfigService;
  const service = new AccountInvitationsService(
    prisma as unknown as PrismaService,
    { auth: { admin } } as unknown as SupabaseClient,
    config,
  );
  return { service, prisma, requests, admin, auditCreate };
}

function audits(auditCreate: jest.Mock) {
  return (auditCreate.mock.calls as [{ data: Record<string, unknown> }][]).map(
    ([call]) => call.data,
  );
}

const dto = { email: 'new@usc.edu.ph', fullName: 'Juan dela Cruz' };

describe('approverRoleFor', () => {
  it('pairs each role with the other one', () => {
    expect(approverRoleFor('CURATOR')).toBe('DEVELOPER');
    expect(approverRoleFor('DEVELOPER')).toBe('CURATOR');
  });
});

describe('AccountInvitationsController', () => {
  it('is open to both roles; the service decides who may review', () => {
    expect(
      new Reflector().get<string[]>(ROLES_KEY, AccountInvitationsController),
    ).toEqual(['CURATOR', 'DEVELOPER']);
  });
});

describe('CreateInvitationRequestDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
  const metadata: ArgumentMetadata = {
    type: 'body',
    metatype: CreateInvitationRequestDto,
  };

  it('trims the name and normalizes the email', async () => {
    await expect(
      pipe.transform(
        { email: ' New@USC.edu.ph ', fullName: ' Juan ', role: 'CURATOR' },
        metadata,
      ),
    ).resolves.toEqual({
      email: 'new@usc.edu.ph',
      fullName: 'Juan',
      role: 'CURATOR',
    });
  });

  it.each([
    { email: 'not-an-email', fullName: 'Juan', role: 'CURATOR' },
    { email: 'new@usc.edu.ph', fullName: '   ', role: 'CURATOR' },
    { email: 'new@usc.edu.ph', fullName: 'Juan', role: 'ADMIN' },
    { email: 'new@usc.edu.ph', fullName: 'Juan' },
  ])('rejects %j', async (body) => {
    await expect(pipe.transform(body, metadata)).rejects.toThrow();
  });
});

describe('AccountInvitationsService.create', () => {
  it('stores a curator request for Developer approval without emailing anyone', async () => {
    const { service, requests, admin, auditCreate } = build();

    const result = await service.create({ ...dto, role: 'CURATOR' }, curator);

    expect(admin.inviteUserByEmail).not.toHaveBeenCalled();
    expect(requests.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          requested_by: 'acc-curator',
          approver_role: 'DEVELOPER',
          role: 'CURATOR',
        }) as object,
      }),
    );
    expect(result.status).toBe('PENDING');
    expect(audits(auditCreate).at(-1)).toMatchObject({
      action: 'REQUEST_INVITATION',
      status: 'SUCCESS',
    });
  });

  it('sends a Developer request to a curator for approval', async () => {
    const { service, requests, admin } = build();

    await service.create({ ...dto, role: 'DEVELOPER' }, developer);

    expect(admin.inviteUserByEmail).not.toHaveBeenCalled();
    expect(requests.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ approver_role: 'CURATOR' }) as object,
      }),
    );
  });

  it('refuses a curator asking for a Developer account and audits DENIED', async () => {
    const { service, requests, auditCreate } = build();

    await expect(
      service.create({ ...dto, role: 'DEVELOPER' }, curator),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(requests.create).not.toHaveBeenCalled();
    expect(audits(auditCreate).at(-1)).toMatchObject({ status: 'DENIED' });
  });

  it('refuses an email that already has an account', async () => {
    const { service, prisma, requests } = build();
    prisma.users.findFirst.mockResolvedValue({ id: 'auth-x' });

    await expect(
      service.create({ ...dto, role: 'CURATOR' }, curator),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(requests.create).not.toHaveBeenCalled();
  });

  it('refuses a second pending request for the same email', async () => {
    const { service, requests } = build();
    requests.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await expect(
      service.create({ ...dto, role: 'CURATOR' }, curator),
    ).rejects.toThrow('already waiting for approval');
  });

  it('sends the first curator invitation without review when no curator could approve it', async () => {
    const { service, requests, admin, auditCreate } = build({
      acceptedCurator: false,
    });

    const result = await service.create({ ...dto, role: 'CURATOR' }, developer);

    expect(admin.inviteUserByEmail).toHaveBeenCalledTimes(1);
    expect(requests.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'APPROVED',
          review_note: BOOTSTRAP_NOTE,
          created_account_id: 'acc-new',
        }) as object,
      }),
    );
    expect(result.status).toBe('APPROVED');
    expect(audits(auditCreate).at(-1)).toMatchObject({
      details: expect.objectContaining({ bootstrap: true }) as object,
    });
  });

  it('never skips review for a Developer account, even without curators', async () => {
    const { service, admin } = build({ acceptedCurator: false });

    await service.create({ ...dto, role: 'DEVELOPER' }, developer);

    expect(admin.inviteUserByEmail).not.toHaveBeenCalled();
  });
});

describe('AccountInvitationsService.approve', () => {
  it('lets the Developer approve a curator request, then creates the account and emails the link', async () => {
    const { service, requests, admin, auditCreate } = build();

    const result = await service.approve('req-1', developer);

    expect(requests.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'req-1', status: 'PENDING' },
        data: expect.objectContaining({
          status: 'APPROVED',
          reviewed_by: 'acc-dev',
        }) as object,
      }),
    );
    expect(admin.inviteUserByEmail).toHaveBeenCalledWith(
      'new@usc.edu.ph',
      expect.objectContaining({
        redirectTo: 'https://biosphere.test/login/accept-invite',
      }),
    );
    expect(admin.updateUserById).toHaveBeenCalledWith('auth-new', {
      app_metadata: { role: 'CURATOR', onboarding_pending: true },
    });
    expect(result.createdAccountId).toBe('acc-new');
    expect(audits(auditCreate).at(-1)).toMatchObject({
      action: 'APPROVE_INVITATION',
      status: 'SUCCESS',
    });
  });

  it('refuses a curator approving a curator request', async () => {
    const { service, admin, auditCreate } = build({
      request: requestRow({ requested_by: 'acc-other-curator' }),
    });

    await expect(service.approve('req-1', curator)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(admin.inviteUserByEmail).not.toHaveBeenCalled();
    expect(audits(auditCreate).at(-1)).toMatchObject({ status: 'DENIED' });
  });

  it('refuses the requester approving their own request', async () => {
    const { service, admin } = build({
      request: requestRow({
        requested_by: 'acc-dev',
        approver_role: 'DEVELOPER',
      }),
    });

    await expect(service.approve('req-1', developer)).rejects.toThrow(
      'your own request',
    );
    expect(admin.inviteUserByEmail).not.toHaveBeenCalled();
  });

  it('refuses a request that is no longer pending', async () => {
    const { service, admin } = build({
      request: requestRow({ status: 'REJECTED' }),
    });

    await expect(service.approve('req-1', developer)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(admin.inviteUserByEmail).not.toHaveBeenCalled();
  });

  it('sends nothing when another approver claimed the request first', async () => {
    const { service, requests, admin } = build();
    requests.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.approve('req-1', developer)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(admin.inviteUserByEmail).not.toHaveBeenCalled();
  });

  it('puts the request back to pending when the email cannot be sent', async () => {
    const { service, requests, admin, auditCreate } = build();
    admin.inviteUserByEmail.mockResolvedValue({
      data: null,
      error: { message: 'smtp down', status: 500 },
    });

    await expect(service.approve('req-1', developer)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(requests.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'PENDING',
          reviewed_by: null,
        }) as object,
      }),
    );
    expect(audits(auditCreate).at(-1)).toMatchObject({ status: 'FAILED' });
  });
});

describe('AccountInvitationsService.reject', () => {
  it('records the reason and emails no one', async () => {
    const { service, requests, admin, auditCreate } = build();

    await service.reject(
      'req-1',
      { reason: 'Not on the hiring list' },
      developer,
    );

    expect(requests.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'REJECTED',
          review_note: 'Not on the hiring list',
        }) as object,
      }),
    );
    expect(admin.inviteUserByEmail).not.toHaveBeenCalled();
    expect(audits(auditCreate).at(-1)).toMatchObject({
      action: 'REJECT_INVITATION',
      status: 'SUCCESS',
    });
  });

  it('refuses a reviewer from the wrong role', async () => {
    const { service, requests } = build({
      request: requestRow({
        requested_by: 'acc-dev',
        approver_role: 'CURATOR',
      }),
    });

    await expect(
      service.reject('req-1', { reason: 'no' }, developer),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(requests.updateMany).not.toHaveBeenCalled();
  });
});

describe('AccountInvitationsService.cancel', () => {
  it('lets the requester withdraw a pending request', async () => {
    const { service, requests } = build();

    await service.cancel('req-1', curator);

    expect(requests.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'req-1', status: 'PENDING' },
        data: expect.objectContaining({ status: 'CANCELLED' }) as object,
      }),
    );
  });

  it('refuses anyone else', async () => {
    const { service, requests } = build();

    await expect(service.cancel('req-1', developer)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(requests.updateMany).not.toHaveBeenCalled();
  });
});

describe('AccountInvitationsService.list', () => {
  it('tells each caller what they may do with a request', async () => {
    const { service } = build();

    const [asDeveloper] = await service.list(developer);
    const [asCurator] = await service.list(curator);

    expect(asDeveloper).toMatchObject({ canReview: true, canCancel: false });
    expect(asCurator).toMatchObject({ canReview: false, canCancel: true });
  });
});

import {
  ArgumentMetadata,
  ConflictException,
  ForbiddenException,
  HttpException,
  ValidationPipe,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/types/auth.types';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import {
  AccountInvitationsService,
  BOOTSTRAP_NOTE,
  IN_FLIGHT_MS,
  approverRoleFor,
} from './account-invitations.service';
import { AccountInvitationsController } from './account-invitations.controller';
import { CreateInvitationRequestDto } from './dto/create-invitation-request.dto';
import { ListInvitationRequestsQueryDto } from './dto/list-invitation-requests-query.dto';

// ---------------------------------------------------------------------------
// In-memory stand-ins. The request store applies the where-clause subset the
// service uses (equality, in, not, lt, OR) and the two partial unique indexes
// from the migrations, so filtering, paging and bootstrap races are exercised
// against independent rules rather than canned answers. They do not prove
// PostgreSQL behavior; the migration SQL defines that.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'OR') return (condition as Row[]).some((w) => matches(row, w));
    if (key === 'AND')
      return (condition as Row[]).every((w) => matches(row, w));
    const value = row[key];
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Date)
    ) {
      const c = condition as Row;
      if ('in' in c) return (c.in as unknown[]).includes(value);
      if ('not' in c) return value !== c.not;
      if ('lt' in c) return value instanceof Date && value < (c.lt as Date);
      if ('equals' in c) {
        return c.mode === 'insensitive'
          ? String(value).toLowerCase() === String(c.equals).toLowerCase()
          : value === c.equals;
      }
      // A relation filter, e.g. requester: { status: 'ACTIVE' }.
      if (value !== null && typeof value === 'object') {
        return matches(value as Row, c);
      }
      return false;
    }
    return value === condition;
  });
}

function uniqueViolation() {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
  });
}

const CLOSED = ['APPROVED', 'REJECTED', 'CANCELLED'];

function createWorld() {
  const accounts: Row[] = [];
  const authUsers: Row[] = [];
  const requests: Row[] = [];
  const audits: Row[] = [];
  const faults = {
    finalUpdate: false,
    deleteUser: false,
    inviteThrows: false,
    inviteError: null as null | { message: string; status: number },
    accountCreate: false,
  };

  const person = (id: unknown) => {
    const account = accounts.find((a) => a.id === id);
    return account
      ? {
          id: account.id,
          full_name: account.full_name,
          role: account.role,
          status: account.status,
        }
      : null;
  };
  const view = (row: Row) => ({
    ...row,
    requester: person(row.requested_by),
    reviewer: row.reviewed_by ? person(row.reviewed_by) : null,
  });
  const violatesIndexes = (candidate: Row, self?: Row) =>
    requests.some(
      (other) =>
        other !== self &&
        ((!CLOSED.includes(other.status as string) &&
          !CLOSED.includes(candidate.status as string) &&
          other.email === candidate.email) ||
          (other.bootstrap &&
            candidate.bootstrap &&
            other.status !== 'CANCELLED' &&
            candidate.status !== 'CANCELLED')),
    );

  const requestStore = {
    create: jest.fn(({ data }: { data: Row }) => {
      const row: Row = {
        id: randomUUID(),
        status: 'PENDING',
        reviewed_by: null,
        reviewed_at: null,
        review_note: null,
        created_account_id: null,
        provisioning_started_at: null,
        bootstrap: false,
        last_error: null,
        created_at: new Date(Date.now() + requests.length),
        ...data,
      };
      if (violatesIndexes(row)) return Promise.reject(uniqueViolation());
      requests.push(row);
      return Promise.resolve(view(row));
    }),
    findUnique: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(
        (() => {
          const row = requests.find((r) => r.id === where.id);
          return row ? view(row) : null;
        })(),
      ),
    ),
    findUniqueOrThrow: jest.fn(({ where }: { where: Row }) => {
      const row = requests.find((r) => r.id === where.id);
      return row
        ? Promise.resolve(view(row))
        : Promise.reject(new Error('not found'));
    }),
    findMany: jest.fn(
      ({
        where,
        skip = 0,
        take,
      }: {
        where?: Row;
        skip?: number;
        take?: number;
      }) => {
        const sorted = requests
          .filter((r) => matches(r, where))
          .sort(
            (a, b) =>
              (b.created_at as Date).getTime() -
              (a.created_at as Date).getTime(),
          );
        return Promise.resolve(
          sorted
            .slice(skip, take === undefined ? undefined : skip + take)
            .map(view),
        );
      },
    ),
    count: jest.fn((args?: { where?: Row }) =>
      Promise.resolve(requests.filter((r) => matches(r, args?.where)).length),
    ),
    update: jest.fn(({ where, data }: { where: Row; data: Row }) => {
      if (faults.finalUpdate)
        return Promise.reject(new Error('connection lost'));
      const row = requests.find((r) => r.id === where.id);
      if (!row) return Promise.reject(new Error('not found'));
      Object.assign(row, data);
      return Promise.resolve(view(row));
    }),
    updateMany: jest.fn(({ where, data }: { where: Row; data: Row }) => {
      const hits = requests.filter((r) => matches(view(r), where));
      for (const row of hits) {
        const next = { ...row, ...data };
        if (violatesIndexes(next, row))
          return Promise.reject(uniqueViolation());
        Object.assign(row, data);
      }
      return Promise.resolve({ count: hits.length });
    }),
  };

  const prisma = {
    account_invitation_request: requestStore,
    user_account: {
      count: jest.fn((args?: { where?: Row }) =>
        Promise.resolve(accounts.filter((a) => matches(a, args?.where)).length),
      ),
      findUnique: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(accounts.find((a) => matches(a, where)) ?? null),
      ),
      create: jest.fn(({ data }: { data: Row }) => {
        if (faults.accountCreate)
          return Promise.reject(new Error('insert failed'));
        const row = { id: randomUUID(), ...data };
        accounts.push(row);
        return Promise.resolve(row);
      }),
    },
    users: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(authUsers.find((u) => matches(u, where)) ?? null),
      ),
    },
    audit_log: {
      create: jest.fn(({ data }: { data: Row }) => {
        audits.push(data);
        return Promise.resolve(data);
      }),
    },
  };

  const admin = {
    inviteUserByEmail: jest.fn((email: string) => {
      if (faults.inviteThrows) {
        // The call reached the provider, then the response was lost.
        authUsers.push({ id: randomUUID(), email });
        return Promise.reject(new Error('socket hang up'));
      }
      if (faults.inviteError) {
        return Promise.resolve({ data: null, error: faults.inviteError });
      }
      const user = { id: randomUUID(), email };
      authUsers.push(user);
      return Promise.resolve({ data: { user }, error: null });
    }),
    updateUserById: jest.fn(() => Promise.resolve({ data: {}, error: null })),
    deleteUser: jest.fn((id: string) => {
      if (faults.deleteUser) {
        return Promise.resolve({
          data: null,
          error: { message: 'provider down' },
        });
      }
      const index = authUsers.findIndex((u) => u.id === id);
      if (index >= 0) authUsers.splice(index, 1);
      return Promise.resolve({ data: {}, error: null });
    }),
  };

  const config = {
    getOrThrow: jest.fn().mockReturnValue('https://biosphere.test/'),
  } as unknown as ConfigService;
  const service = new AccountInvitationsService(
    prisma as unknown as PrismaService,
    { auth: { admin } } as unknown as SupabaseClient,
    config,
  );

  function addAccount(role: 'CURATOR' | 'DEVELOPER', status = 'ACTIVE') {
    const id = randomUUID();
    accounts.push({
      id,
      auth_user_id: randomUUID(),
      full_name: `${role} ${id.slice(0, 4)}`,
      role,
      status,
    });
    const actor: AuthenticatedUser = {
      id: `auth-${id}`,
      accountId: id,
      email: null,
      role,
    };
    return actor;
  }

  function deactivate(actor: AuthenticatedUser) {
    accounts.find((a) => a.id === actor.accountId)!.status = 'INACTIVE';
  }

  /** Pretends the approval started long enough ago to be checked. */
  function age(requestId: string) {
    const row = requests.find((r) => r.id === requestId)!;
    row.provisioning_started_at = new Date(Date.now() - IN_FLIGHT_MS - 1000);
  }

  return {
    service,
    prisma,
    admin,
    accounts,
    authUsers,
    requests,
    audits,
    faults,
    addAccount,
    deactivate,
    age,
  };
}

async function caught(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    return error as HttpException;
  }
  throw new Error('expected a rejection');
}

function body(error: HttpException) {
  return error.getResponse() as { message: string; outcome?: string };
}

const invite = (email: string, role: 'CURATOR' | 'DEVELOPER' = 'CURATOR') => ({
  email,
  fullName: 'Juan dela Cruz',
  role,
});

// ---------------------------------------------------------------------------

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

describe('request DTOs', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  it('normalizes an invitation request', async () => {
    const metadata: ArgumentMetadata = {
      type: 'body',
      metatype: CreateInvitationRequestDto,
    };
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
    await expect(
      pipe.transform(
        { email: 'new@usc.edu.ph', fullName: 'Juan', role: 'ADMIN' },
        metadata,
      ),
    ).rejects.toThrow();
  });

  it('parses list paging and refuses an unknown view or oversized page', async () => {
    const metadata: ArgumentMetadata = {
      type: 'query',
      metatype: ListInvitationRequestsQueryDto,
    };
    await expect(
      pipe.transform(
        { view: 'needs-action', page: '2', limit: '25' },
        metadata,
      ),
    ).resolves.toEqual({ view: 'needs-action', page: 2, limit: 25 });
    await expect(
      pipe.transform({ view: 'everything' }, metadata),
    ).rejects.toThrow();
    await expect(pipe.transform({ limit: '500' }, metadata)).rejects.toThrow();
  });
});

describe('requests and review', () => {
  it('stores a curator request for the Developer without emailing anyone', async () => {
    const world = createWorld();
    const curator = world.addAccount('CURATOR');
    world.addAccount('DEVELOPER');

    const result = await world.service.create(
      invite('new@usc.edu.ph'),
      curator,
    );

    expect(result).toMatchObject({
      status: 'PENDING',
      approverRole: 'DEVELOPER',
      bootstrap: false,
    });
    expect(world.admin.inviteUserByEmail).not.toHaveBeenCalled();
  });

  it('refuses a curator asking for a Developer account', async () => {
    const world = createWorld();
    const curator = world.addAccount('CURATOR');

    await expect(
      world.service.create(invite('d@usc.edu.ph', 'DEVELOPER'), curator),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(world.requests).toHaveLength(0);
  });

  it('approves: claims, creates the account, links it', async () => {
    const world = createWorld();
    const curator = world.addAccount('CURATOR');
    const developer = world.addAccount('DEVELOPER');
    const request = await world.service.create(
      invite('new@usc.edu.ph'),
      curator,
    );

    const result = await world.service.approve(request.id, developer);

    expect(result.status).toBe('APPROVED');
    expect(result.createdAccountId).toEqual(expect.any(String));
    expect(world.admin.inviteUserByEmail).toHaveBeenCalledTimes(1);
  });

  it('refuses self-review and the wrong role', async () => {
    const world = createWorld();
    const curator = world.addAccount('CURATOR');
    const otherCurator = world.addAccount('CURATOR');
    const request = await world.service.create(
      invite('new@usc.edu.ph'),
      curator,
    );

    await expect(
      world.service.approve(request.id, curator),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      world.service.approve(request.id, otherCurator),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(world.admin.inviteUserByEmail).not.toHaveBeenCalled();
  });

  it('rejects with a reason and cancels only for the requester', async () => {
    const world = createWorld();
    const curator = world.addAccount('CURATOR');
    const developer = world.addAccount('DEVELOPER');
    const first = await world.service.create(invite('a@usc.edu.ph'), curator);
    const second = await world.service.create(invite('b@usc.edu.ph'), curator);

    await world.service.reject(first.id, { reason: 'Not hired' }, developer);
    await expect(
      world.service.cancel(second.id, developer),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await world.service.cancel(second.id, curator);

    expect(world.requests.map((r) => r.status)).toEqual([
      'REJECTED',
      'CANCELLED',
    ]);
    expect(world.admin.inviteUserByEmail).not.toHaveBeenCalled();
  });
});

describe('approval recovery', () => {
  async function pendingRequest() {
    const world = createWorld();
    const curator = world.addAccount('CURATOR');
    const developer = world.addAccount('DEVELOPER');
    const request = await world.service.create(
      invite('new@usc.edu.ph'),
      curator,
    );
    return { world, curator, developer, request };
  }

  it('reports NOT_SENT and reopens when the provider refused before creating anything', async () => {
    const { world, developer, request } = await pendingRequest();
    world.faults.inviteError = { message: 'smtp down', status: 500 };

    const error = await caught(world.service.approve(request.id, developer));

    expect(body(error).outcome).toBe('NOT_SENT');
    expect(world.requests[0]).toMatchObject({
      status: 'PENDING',
      reviewed_by: null,
    });
    expect(world.authUsers).toHaveLength(0);
  });

  it('reports NOT_SENT when the half-created invite was removed and confirmed', async () => {
    const { world, developer, request } = await pendingRequest();
    world.faults.accountCreate = true;

    const error = await caught(world.service.approve(request.id, developer));

    expect(body(error).outcome).toBe('NOT_SENT');
    expect(world.authUsers).toHaveLength(0);
    expect(world.requests[0].status).toBe('PENDING');
  });

  it('final persistence failure: the account exists, so it reports UNCONFIRMED and keeps PROVISIONING', async () => {
    const { world, developer, request } = await pendingRequest();
    world.faults.finalUpdate = true;

    const error = await caught(world.service.approve(request.id, developer));

    expect(error.getStatus()).toBe(500);
    expect(body(error).outcome).toBe('UNCONFIRMED');
    expect(world.requests[0]).toMatchObject({
      status: 'PROVISIONING',
      created_account_id: null,
    });
    expect(
      world.accounts.filter((a) => a.full_name === 'Juan dela Cruz'),
    ).toHaveLength(1);
    // Approving again is refused instead of sending a second invitation.
    world.faults.finalUpdate = false;
    await expect(world.service.approve(request.id, developer)).rejects.toThrow(
      'Check status',
    );
    expect(world.admin.inviteUserByEmail).toHaveBeenCalledTimes(1);
  });

  it('failed cleanup: the auth user may still be live, so it reports UNCONFIRMED and keeps PROVISIONING', async () => {
    const { world, developer, request } = await pendingRequest();
    world.faults.accountCreate = true;
    world.faults.deleteUser = true;

    const error = await caught(world.service.approve(request.id, developer));

    expect(body(error).outcome).toBe('UNCONFIRMED');
    expect(world.authUsers).toHaveLength(1);
    expect(world.requests[0]).toMatchObject({ status: 'PROVISIONING' });
    expect(world.requests[0].last_error).toEqual(expect.any(String));
  });

  it('a provider call that broke mid-way is UNCONFIRMED, never NOT_SENT', async () => {
    const { world, developer, request } = await pendingRequest();
    world.faults.inviteThrows = true;

    const error = await caught(world.service.approve(request.id, developer));

    expect(body(error).outcome).toBe('UNCONFIRMED');
    expect(world.requests[0].status).toBe('PROVISIONING');
  });

  it('recovery: a status check links the account created before the lost write, without a new email', async () => {
    const { world, developer, request } = await pendingRequest();
    world.faults.finalUpdate = true;
    await caught(world.service.approve(request.id, developer));
    world.faults.finalUpdate = false;

    // Too early: the approval might still be running.
    await expect(
      world.service.reconcile(request.id, developer),
    ).rejects.toThrow('still being sent');
    world.age(request.id);
    const result = await world.service.reconcile(request.id, developer);

    expect(result.status).toBe('APPROVED');
    expect(result.createdAccountId).toBe(
      world.accounts.find((a) => a.full_name === 'Juan dela Cruz')!.id,
    );
    expect(world.admin.inviteUserByEmail).toHaveBeenCalledTimes(1);
    expect(world.audits.at(-1)).toMatchObject({
      action: 'RECONCILE_INVITATION',
      status: 'SUCCESS',
      details: expect.objectContaining({ result: 'LINKED' }) as object,
    });
  });

  it('recovery: a status check removes a half-created invite and reopens the request', async () => {
    const { world, developer, request } = await pendingRequest();
    world.faults.accountCreate = true;
    world.faults.deleteUser = true;
    await caught(world.service.approve(request.id, developer));

    world.age(request.id);
    // Cleanup still failing: stays unconfirmed.
    expect(
      body(await caught(world.service.reconcile(request.id, developer)))
        .outcome,
    ).toBe('UNCONFIRMED');
    expect(world.requests[0].status).toBe('PROVISIONING');

    world.faults.deleteUser = false;
    const result = await world.service.reconcile(request.id, developer);
    expect(result.status).toBe('PENDING');
    expect(world.authUsers).toHaveLength(0);

    // Now a retry is genuinely safe and sends exactly one live invitation.
    world.faults.accountCreate = false;
    expect((await world.service.approve(request.id, developer)).status).toBe(
      'APPROVED',
    );
  });

  it('recovery: when nothing exists the request simply reopens', async () => {
    const { world, developer, request } = await pendingRequest();
    world.faults.inviteThrows = true;
    await caught(world.service.approve(request.id, developer));
    world.authUsers.length = 0; // the provider never kept the user

    world.age(request.id);
    expect((await world.service.reconcile(request.id, developer)).status).toBe(
      'PENDING',
    );
  });

  it('only someone who may approve can run the status check', async () => {
    const { world, curator, developer, request } = await pendingRequest();
    world.faults.finalUpdate = true;
    await caught(world.service.approve(request.id, developer));
    world.age(request.id);

    await expect(
      world.service.reconcile(request.id, curator),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('bootstrap', () => {
  it('sends one first-curator invitation while no curator ever existed', async () => {
    const world = createWorld();
    const developer = world.addAccount('DEVELOPER');

    const result = await world.service.create(
      invite('first@usc.edu.ph'),
      developer,
    );

    expect(result).toMatchObject({
      status: 'APPROVED',
      bootstrap: true,
      reviewNote: BOOTSTRAP_NOTE,
    });
    expect(world.admin.inviteUserByEmail).toHaveBeenCalledTimes(1);
  });

  it('consecutive attempts before the first acceptance need approval', async () => {
    const world = createWorld();
    const developer = world.addAccount('DEVELOPER');
    await world.service.create(invite('first@usc.edu.ph'), developer);

    const second = await world.service.create(
      invite('second@usc.edu.ph'),
      developer,
    );

    expect(second).toMatchObject({
      status: 'PENDING',
      bootstrap: false,
      approverRole: 'CURATOR',
    });
    expect(world.admin.inviteUserByEmail).toHaveBeenCalledTimes(1);
  });

  it('concurrent attempts send at most one invitation', async () => {
    const world = createWorld();
    const developer = world.addAccount('DEVELOPER');

    const results = await Promise.allSettled([
      world.service.create(invite('a@usc.edu.ph'), developer),
      world.service.create(invite('b@usc.edu.ph'), developer),
      world.service.create(invite('c@usc.edu.ph'), developer),
    ]);

    expect(world.admin.inviteUserByEmail).toHaveBeenCalledTimes(1);
    expect(
      world.requests.filter((r) => r.bootstrap && r.status !== 'CANCELLED'),
    ).toHaveLength(1);
    const refused = results.filter((r) => r.status === 'rejected');
    for (const result of refused) {
      expect(result.reason).toBeInstanceOf(ConflictException);
    }
  });

  it('is unavailable in an established system whose curators are all inactive', async () => {
    const world = createWorld();
    const developer = world.addAccount('DEVELOPER');
    world.addAccount('CURATOR', 'INACTIVE');

    const result = await world.service.create(
      invite('new@usc.edu.ph'),
      developer,
    );

    expect(result).toMatchObject({ status: 'PENDING', bootstrap: false });
    expect(world.admin.inviteUserByEmail).not.toHaveBeenCalled();
  });

  it('a bootstrap that confirmed nothing was sent gives its single slot back', async () => {
    const world = createWorld();
    const developer = world.addAccount('DEVELOPER');
    world.faults.inviteError = { message: 'smtp down', status: 500 };

    expect(
      body(
        await caught(world.service.create(invite('a@usc.edu.ph'), developer)),
      ).outcome,
    ).toBe('NOT_SENT');
    world.faults.inviteError = null;
    const retry = await world.service.create(invite('a@usc.edu.ph'), developer);

    expect(retry).toMatchObject({ status: 'APPROVED', bootstrap: true });
  });

  it('an unconfirmed bootstrap holds the slot until the Developer checks it', async () => {
    const world = createWorld();
    const developer = world.addAccount('DEVELOPER');
    world.faults.inviteThrows = true;
    await caught(world.service.create(invite('a@usc.edu.ph'), developer));
    world.faults.inviteThrows = false;

    const other = await world.service.create(invite('b@usc.edu.ph'), developer);
    expect(other).toMatchObject({ status: 'PENDING', bootstrap: false });

    const bootstrapRow = world.requests.find((r) => r.bootstrap)!;
    world.age(bootstrapRow.id as string);
    world.authUsers.length = 0;
    expect(
      (await world.service.reconcile(bootstrapRow.id as string, developer))
        .status,
    ).toBe('CANCELLED');
  });
});

describe('server-side filtering and paging', () => {
  it('finds an older pending request behind more than 100 newer decided ones', async () => {
    const world = createWorld();
    const curator = world.addAccount('CURATOR');
    const developer = world.addAccount('DEVELOPER');
    const old = await world.service.create(invite('old@usc.edu.ph'), curator);
    for (let i = 0; i < 120; i += 1) {
      const request = await world.service.create(
        invite(`n${i}@usc.edu.ph`),
        curator,
      );
      await world.service.reject(request.id, { reason: 'No' }, developer);
    }

    const needsAction = await world.service.list(developer, {
      view: 'needs-action',
      limit: 10,
    });
    const open = await world.service.list(developer, { view: 'open' });
    const decided = await world.service.list(developer, {
      view: 'decided',
      page: 13,
      limit: 10,
    });

    expect(needsAction.items.map((r) => r.id)).toEqual([old.id]);
    expect(needsAction.counts).toEqual({
      needsAction: 1,
      open: 1,
      decided: 120,
      all: 121,
    });
    expect(open.total).toBe(1);
    expect(decided).toMatchObject({ total: 120, page: 13 });
    expect(decided.items).toHaveLength(0);
    // The requester sees it as open, but it does not need their action.
    expect(
      (await world.service.list(curator, { view: 'needs-action' })).total,
    ).toBe(0);
  });

  it('pages newest first without overlap', async () => {
    const world = createWorld();
    const curator = world.addAccount('CURATOR');
    for (let i = 0; i < 25; i += 1)
      await world.service.create(invite(`p${i}@usc.edu.ph`), curator);

    const first = await world.service.list(curator, {
      view: 'open',
      page: 1,
      limit: 10,
    });
    const third = await world.service.list(curator, {
      view: 'open',
      page: 3,
      limit: 10,
    });

    expect(first.items[0].email).toBe('p24@usc.edu.ph');
    expect(third.items.map((r) => r.email)).toEqual([
      'p4@usc.edu.ph',
      'p3@usc.edu.ph',
      'p2@usc.edu.ph',
      'p1@usc.edu.ph',
      'p0@usc.edu.ph',
    ]);
  });

  it('counts a stale unconfirmed approval as needing action from those who may check it', async () => {
    const world = createWorld();
    const curator = world.addAccount('CURATOR');
    const developer = world.addAccount('DEVELOPER');
    const request = await world.service.create(
      invite('new@usc.edu.ph'),
      curator,
    );
    world.faults.finalUpdate = true;
    await caught(world.service.approve(request.id, developer));

    expect(
      (await world.service.list(developer, { view: 'needs-action' })).total,
    ).toBe(0);
    world.age(request.id);
    const page = await world.service.list(developer, { view: 'needs-action' });
    expect(page.items[0]).toMatchObject({
      status: 'PROVISIONING',
      needsCheck: true,
      canReconcile: true,
    });
  });
});

describe('requester recheck on approval', () => {
  it('cancels instead of sending when the requester was deactivated while waiting', async () => {
    const world = createWorld();
    const curator = world.addAccount('CURATOR');
    const developer = world.addAccount('DEVELOPER');
    const request = await world.service.create(
      invite('new@usc.edu.ph'),
      curator,
    );
    world.deactivate(curator);

    await expect(world.service.approve(request.id, developer)).rejects.toThrow(
      'no longer active',
    );

    expect(world.admin.inviteUserByEmail).not.toHaveBeenCalled();
    expect(world.requests[0]).toMatchObject({ status: 'CANCELLED' });
    expect(world.requests[0].review_note).toMatch(
      /no longer an active account/,
    );
    expect(world.audits.at(-1)).toMatchObject({
      action: 'APPROVE_INVITATION',
      status: 'DENIED',
    });
  });

  it('the claim itself refuses a requester deactivated after the first check', async () => {
    const world = createWorld();
    const curator = world.addAccount('CURATOR');
    const developer = world.addAccount('DEVELOPER');
    const request = await world.service.create(
      invite('new@usc.edu.ph'),
      curator,
    );
    // Deactivated between findReviewable() and the conditional claim.
    const original = world.prisma.account_invitation_request.findUnique;
    world.prisma.account_invitation_request.findUnique = jest.fn(
      async (args: { where: Row }) => {
        const result = await original(args);
        world.deactivate(curator);
        return result;
      },
    );

    await expect(world.service.approve(request.id, developer)).rejects.toThrow(
      'Nothing was sent',
    );
    expect(world.admin.inviteUserByEmail).not.toHaveBeenCalled();
    expect(world.requests[0].status).toBe('PENDING');
  });

  it('still lets an active requester be approved', async () => {
    const world = createWorld();
    const curator = world.addAccount('CURATOR');
    const developer = world.addAccount('DEVELOPER');
    const request = await world.service.create(
      invite('new@usc.edu.ph'),
      curator,
    );

    expect((await world.service.approve(request.id, developer)).status).toBe(
      'APPROVED',
    );
  });
});

describe('bootstrap availability in the list', () => {
  it('is reported only to the Developer, and only before any curator exists', async () => {
    const world = createWorld();
    const developer = world.addAccount('DEVELOPER');

    expect((await world.service.list(developer)).bootstrapAvailable).toBe(true);

    const curator = world.addAccount('CURATOR', 'INACTIVE');
    expect((await world.service.list(developer)).bootstrapAvailable).toBe(
      false,
    );
    expect((await world.service.list(curator)).bootstrapAvailable).toBe(false);
  });

  it('closes once the single bootstrap invitation is used', async () => {
    const world = createWorld();
    const developer = world.addAccount('DEVELOPER');
    world.faults.accountCreate = false;
    world.faults.inviteThrows = true; // unconfirmed: the slot stays taken
    await caught(world.service.create(invite('a@usc.edu.ph'), developer));

    expect((await world.service.list(developer)).bootstrapAvailable).toBe(
      false,
    );
  });
});

import { Test, TestingModule } from '@nestjs/testing';
import { DeveloperController } from './developer.controller';
import { DeveloperService } from './developer.service';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../auth/types/auth.types';

// NOTE: calling controller methods directly (as this file does) bypasses
// Nest's HTTP pipeline — guards, the ValidationPipe, and FileInterceptor
// never run here. That's intentional: this file only proves the controller
// wires params through to the service correctly. Role enforcement,
// multipart parsing, and file-size limits are covered by
// test/developer.e2e-spec.ts instead.

const developerServiceMock = {
  listCuratorAccounts: jest.fn(),
  updateCuratorStatus: jest.fn(),
  resendCuratorInvite: jest.fn(),
  createArAsset: jest.fn(),
  updateArAsset: jest.fn(),
  setArAssetEnabled: jest.fn(),
  removeArAsset: jest.fn(),
};

const auditServiceMock = {
  findAll: jest.fn(),
  findOne: jest.fn(),
};

const currentUser: AuthenticatedUser = {
  id: 'dev-uuid-1',
  accountId: 'dev-account-uuid-1',
  email: 'developer@example.com',
  role: 'DEVELOPER',
};

describe('DeveloperController', () => {
  let controller: DeveloperController;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [DeveloperController],
      providers: [
        { provide: DeveloperService, useValue: developerServiceMock },
        { provide: AuditService, useValue: auditServiceMock },
      ],
    }).compile();

    controller = module.get<DeveloperController>(DeveloperController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('listCurators delegates to the service', async () => {
    developerServiceMock.listCuratorAccounts.mockResolvedValue([{ id: 'a' }]);

    const result = await controller.listCurators();

    expect(developerServiceMock.listCuratorAccounts).toHaveBeenCalledWith();
    expect(result).toEqual([{ id: 'a' }]);
  });

  it('resendCuratorInvite passes the id and acting user id', async () => {
    developerServiceMock.resendCuratorInvite.mockResolvedValue({
      id: 'account-1',
    });

    const result = await controller.resendCuratorInvite(
      'account-1',
      currentUser,
    );

    expect(developerServiceMock.resendCuratorInvite).toHaveBeenCalledWith(
      'account-1',
      'dev-uuid-1',
    );
    expect(result).toEqual({ id: 'account-1' });
  });

  it('updateCuratorStatus passes id, DTO, and acting user id', async () => {
    const dto = { status: 'INACTIVE' as const, authorizationReason: 'test' };
    developerServiceMock.updateCuratorStatus.mockResolvedValue({ id: 'cur-1' });

    const result = await controller.updateCuratorStatus(
      'cur-1',
      dto,
      currentUser,
    );

    expect(developerServiceMock.updateCuratorStatus).toHaveBeenCalledWith(
      'cur-1',
      dto,
      currentUser.id,
    );
    expect(result).toEqual({ id: 'cur-1' });
  });

  it('createArAsset passes the file, DTO, and acting user id', async () => {
    const file = { originalname: 'model.glb' } as Express.Multer.File;
    const dto = { exhibitId: 'exhibit-1', modelFormat: 'glb' as const };
    developerServiceMock.createArAsset.mockResolvedValue({ id: 'asset-1' });

    const result = await controller.createArAsset(file, dto, currentUser);

    expect(developerServiceMock.createArAsset).toHaveBeenCalledWith(
      file,
      dto,
      currentUser.id,
    );
    expect(result).toEqual({ id: 'asset-1' });
  });

  it('updateArAsset passes id, optional file, DTO, and acting user id', async () => {
    developerServiceMock.updateArAsset.mockResolvedValue({ id: 'asset-1' });

    const result = await controller.updateArAsset(
      'asset-1',
      undefined,
      { isEnabled: true },
      currentUser,
    );

    expect(developerServiceMock.updateArAsset).toHaveBeenCalledWith(
      'asset-1',
      undefined,
      { isEnabled: true },
      currentUser.id,
    );
    expect(result).toEqual({ id: 'asset-1' });
  });

  it('activateArAsset calls setArAssetEnabled(id, true, userId, authorizationReference)', async () => {
    developerServiceMock.setArAssetEnabled.mockResolvedValue({
      id: 'asset-1',
      isEnabled: true,
    });

    const result = await controller.activateArAsset(
      'asset-1',
      { authorizationReference: 'Curator memo 2026-07' },
      currentUser,
    );

    expect(developerServiceMock.setArAssetEnabled).toHaveBeenCalledWith(
      'asset-1',
      true,
      currentUser.id,
      'Curator memo 2026-07',
    );
    expect(result.isEnabled).toBe(true);
  });

  it('deactivateArAsset calls setArAssetEnabled(id, false, userId)', async () => {
    developerServiceMock.setArAssetEnabled.mockResolvedValue({
      id: 'asset-1',
      isEnabled: false,
    });

    const result = await controller.deactivateArAsset('asset-1', currentUser);

    expect(developerServiceMock.setArAssetEnabled).toHaveBeenCalledWith(
      'asset-1',
      false,
      currentUser.id,
    );
    expect(result.isEnabled).toBe(false);
  });

  it('removeArAsset delegates to the service', async () => {
    developerServiceMock.removeArAsset.mockResolvedValue({
      id: 'asset-1',
      removed: true,
    });

    const result = await controller.removeArAsset('asset-1', currentUser);

    expect(developerServiceMock.removeArAsset).toHaveBeenCalledWith(
      'asset-1',
      currentUser.id,
    );
    expect(result).toEqual({ id: 'asset-1', removed: true });
  });

  it('lists audit entries limited to the developer, invitation and auth modules', async () => {
    const page = { items: [], total: 0, page: 1, limit: 50 };
    auditServiceMock.findAll.mockResolvedValue(page);
    const query = { page: 1, limit: 50 };

    await expect(controller.listAuditLogs(query)).resolves.toBe(page);
    expect(auditServiceMock.findAll).toHaveBeenCalledWith(query, {
      modules: ['developer', 'account-invitations', 'auth'],
    });
  });

  it('opens one audit entry within the same scope', async () => {
    auditServiceMock.findOne.mockResolvedValue({ id: 'log-1' });

    await expect(controller.getAuditLog('log-1')).resolves.toEqual({
      id: 'log-1',
    });
    expect(auditServiceMock.findOne).toHaveBeenCalledWith('log-1', {
      modules: ['developer', 'account-invitations', 'auth'],
    });
  });
});

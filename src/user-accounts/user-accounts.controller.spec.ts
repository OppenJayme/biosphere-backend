import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { UserAccountsController } from './user-accounts.controller';

describe('UserAccountsController', () => {
  it('limits every user-account route to curators', () => {
    const roles = new Reflector().get<string[]>(
      ROLES_KEY,
      UserAccountsController,
    );
    expect(roles).toEqual(['CURATOR']);
  });

  it('no longer offers a direct invitation route: invitations need approval', () => {
    expect(
      Object.getOwnPropertyNames(UserAccountsController.prototype),
    ).not.toContain('invite');
  });
});

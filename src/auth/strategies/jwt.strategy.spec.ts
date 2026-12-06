import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtStrategy, JwtPayload } from './jwt.strategy';
import { UsersService } from '../../users/users.service';
import { UserRole } from '../../common/enums/user-role.enum';

/**
 * Every request asks that its sign-in is alive (6 December 2026). A token
 * naming no sign-in cannot be ended, so it is refused before anything is
 * asked of the database.
 */
describe('JwtStrategy — the sign-in behind the token', () => {
  const user = {
    id: 'u1',
    email: null,
    role: UserRole.PUBLISHER,
    congregationId: 'c1',
    uiLanguage: 'ru',
    isOwner: false,
    isActive: true,
  };
  const make = (alive: boolean) => {
    const users = {
      findById: jest.fn().mockResolvedValue(user),
      signInAlive: jest.fn().mockResolvedValue(alive),
    };
    const config = { get: () => 'secret-long-enough-for-the-strategy-x' };
    return {
      users,
      strategy: new JwtStrategy(
        config as unknown as ConfigService,
        users as unknown as UsersService,
      ),
    };
  };
  const payload = (fid?: string): JwtPayload => ({
    sub: 'u1',
    email: '',
    role: UserRole.PUBLISHER,
    congregationId: 'c1',
    ...(fid ? { fid } : {}),
  });

  it('lets in a token whose sign-in is alive', async () => {
    const { strategy, users } = make(true);
    await expect(strategy.validate(payload('f1'))).resolves.toMatchObject({
      id: 'u1',
      sessionFamilyId: 'f1',
    });
    expect(users.signInAlive).toHaveBeenCalledWith('u1', 'f1');
  });

  it('refuses a token whose sign-in was ended', async () => {
    const { strategy } = make(false);
    await expect(strategy.validate(payload('f1'))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('refuses a token naming no sign-in, without asking', async () => {
    const { strategy, users } = make(true);
    await expect(strategy.validate(payload())).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(users.signInAlive).not.toHaveBeenCalled();
  });
});

import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { UsersService } from '../../users/users.service';
import { UserRole } from '../../common/enums/user-role.enum';

export interface JwtPayload {
  sub: string;
  email: string;
  role: UserRole;
  congregationId: string;
  /** The sign-in this token came from; a token without one is refused. */
  fid?: string;
  iat?: number;
  exp?: number;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService,
    private readonly usersService: UsersService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get<string>('jwt.secret')!,
    });
  }

  async validate(payload: JwtPayload) {
    const user = await this.usersService.findById(payload.sub);
    if (!user || !user.isActive) {
      throw new UnauthorizedException();
    }
    // The sign-in itself must still be alive, not only the account: an
    // ended sign-in (signing out, «Выйти там», «на всех устройствах», a new
    // password, a departure) stops its access tokens at once instead of
    // after up to fifteen minutes (6 December 2026). Every token is issued
    // naming its sign-in (AuthService.signAccessToken); one that names none
    // cannot be ended, so it is not taken.
    if (
      !payload.fid ||
      !(await this.usersService.signInAlive(user.id, payload.fid))
    ) {
      throw new UnauthorizedException();
    }
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      congregationId: user.congregationId,
      uiLanguage: user.uiLanguage,
      isOwner: user.isOwner === true,
      sessionFamilyId: payload.fid,
    };
  }
}

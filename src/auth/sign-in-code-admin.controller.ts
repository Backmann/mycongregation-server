import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { UserRole } from '../common/enums/user-role.enum';
import { CurrentUser } from './decorators/current-user.decorator';
import type { AuthenticatedUser } from './decorators/current-user.decorator';
import { SignInCodeService } from './sign-in-code.service';

/**
 * A sign-in code an administrator makes for somebody (3 December 2026): the
 * way in for a person whose only phone is lost and who has no mailbox —
 * without setting a new password for him.
 */
@Controller('users')
@UseGuards(RolesGuard)
@Roles(UserRole.ADMIN)
export class SignInCodeAdminController {
  constructor(private readonly signInCodes: SignInCodeService) {}

  @Post(':id/sign-in-code')
  create(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.signInCodes.createFor(admin, id);
  }

  /** Where this person is signed in (users audit, 6 December 2026). */
  @Get(':id/sessions')
  places(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.signInCodes.placesOf(admin, id);
  }

  /** «Выйти там» — one device of his; the others stay (R-25). */
  @Post(':id/sessions/:familyId/end')
  endOne(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('familyId', ParseUUIDPipe) familyId: string,
  ) {
    return this.signInCodes.endOneFor(admin, id, familyId);
  }

  /** «Выйти на всех устройствах» — the password stays. */
  @Post(':id/sessions/end')
  endAll(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.signInCodes.endAllFor(admin, id);
  }
}

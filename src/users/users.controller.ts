import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Delete,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { UpdateStageDto } from './dto/update-stage.dto';
import { CreateUserDto } from './dto/create-user.dto';
import { ChangeLoginNameDto } from './dto/change-login-name.dto';
import { LinkPublisherDto } from './dto/link-publisher.dto';
import { UpdateUserRoleDto } from './dto/update-user-role.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { NotNeededDto } from './dto/not-needed.dto';
import { WithoutLoginService } from './without-login.service';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { UserRole } from '../common/enums/user-role.enum';
import { TenantId } from '../common/decorators/tenant-id.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';

/**
 * Admin-only user management endpoints (Phase 1 of roles-and-permissions.md).
 *
 * All endpoints are gated by:
 *   - JwtAuthGuard (global APP_GUARD)
 *   - RolesGuard + @Roles(ADMIN) on the class
 *   - @TenantId() scoping every operation to the caller's congregation
 *
 * Business-logic invariants (enforced in UsersService):
 *   - cannot change your own role
 *   - cannot deactivate yourself
 *   - cannot demote / deactivate the last active admin in a congregation
 */
@Controller('users')
@UseGuards(RolesGuard)
@Roles(UserRole.ADMIN)
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly withoutLogin: WithoutLoginService,
  ) {}

  @Get()
  list(
    @TenantId() congregationId: string,
    @CurrentUser() current: AuthenticatedUser,
  ) {
    return this.usersService.findAllInCongregation(congregationId, current.id);
  }

  /** Cards with no sign-in, and «Вход не нужен» (users screen, R-25). */
  @Get('without-login')
  listWithoutLogin(@TenantId() congregationId: string) {
    return this.withoutLogin.report(congregationId);
  }

  @Put('without-login/:publisherId/not-needed')
  markNotNeeded(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('publisherId', ParseUUIDPipe) publisherId: string,
    @Body() dto: NotNeededDto,
  ) {
    return this.withoutLogin.mark(admin, publisherId, dto.reason);
  }

  @Delete('without-login/:publisherId/not-needed')
  clearNotNeeded(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('publisherId', ParseUUIDPipe) publisherId: string,
  ) {
    return this.withoutLogin.clear(admin, publisherId);
  }

  @Post()
  create(
    @Body() dto: CreateUserDto,
    @TenantId() congregationId: string,
    @CurrentUser() current: AuthenticatedUser,
  ) {
    return this.usersService.createUserByAdmin(dto, congregationId, current.id);
  }

  /**
   * Who else already signs in with this address.
   *
   * Asked by the grant-access form as the elder types, so it can say what will
   * happen to somebody else BEFORE it happens. Admin-only and scoped to the
   * congregation — outside it, this would be a way to probe for addresses.
   */
  @Get('email-in-use')
  whoElseUses(
    @Query('email') email: string,
    @TenantId() congregationId: string,
  ) {
    return this.usersService.whoElseUses(email ?? '', congregationId);
  }

  /**
   * Correct the login name. Separate from the address on purpose: identity and
   * delivery are different things, and one call for both is what confused them.
   */
  @Patch(':id/login-name')
  changeLoginName(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ChangeLoginNameDto,
    @TenantId() congregationId: string,
    @CurrentUser() current: AuthenticatedUser,
  ) {
    return this.usersService.changeLoginNameByAdmin(
      id,
      dto.loginName,
      congregationId,
      current.id,
    );
  }

  /** A stage screen's name and the digits of its menu (common/stage.ts). */
  @Patch(':id/stage')
  updateStage(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateStageDto,
    @TenantId() congregationId: string,
    @CurrentUser() current: AuthenticatedUser,
  ) {
    return this.usersService.updateStageByAdmin(
      id,
      dto,
      congregationId,
      current.id,
    );
  }

  @Patch(':id/role')
  updateRole(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateUserRoleDto,
    @TenantId() congregationId: string,
    @CurrentUser() current: AuthenticatedUser,
  ) {
    return this.usersService.updateRoleByAdmin(
      id,
      dto.role,
      congregationId,
      current.id,
    );
  }

  /**
   * Point an account at a publisher card — or clear the link with null.
   *
   * Admin only, like every other action on this controller.
   */
  @Patch(':id/publisher')
  linkPublisher(
    @Param('id') id: string,
    @Body() dto: LinkPublisherDto,
    @TenantId() congregationId: string,
    @CurrentUser() current: AuthenticatedUser,
  ) {
    return this.usersService.linkPublisher(
      id,
      dto.publisherId ?? null,
      congregationId,
      current.id,
    );
  }

  @Patch(':id/deactivate')
  deactivate(
    @Param('id', new ParseUUIDPipe()) id: string,
    @TenantId() congregationId: string,
    @CurrentUser() current: AuthenticatedUser,
  ) {
    return this.usersService.setActiveByAdmin(
      id,
      false,
      congregationId,
      current.id,
    );
  }

  @Patch(':id/activate')
  activate(
    @Param('id', new ParseUUIDPipe()) id: string,
    @TenantId() congregationId: string,
    @CurrentUser() current: AuthenticatedUser,
  ) {
    return this.usersService.setActiveByAdmin(
      id,
      true,
      congregationId,
      current.id,
    );
  }

  @Post(':id/reset-password')
  @HttpCode(HttpStatus.NO_CONTENT)
  async resetPassword(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ResetPasswordDto,
    @TenantId() congregationId: string,
    @CurrentUser() current: AuthenticatedUser,
  ): Promise<void> {
    await this.usersService.resetPasswordByAdmin(
      id,
      dto.password,
      congregationId,
      current.id,
    );
  }
}

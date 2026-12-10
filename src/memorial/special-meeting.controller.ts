import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { TenantId } from '../common/decorators/tenant-id.decorator';
import { RequireResponsibility } from '../common/decorators/require-responsibility.decorator';
import { ResponsibilityGuard } from '../common/guards/responsibility.guard';
import { EVENT_TYPE_RESPONSIBILITY } from '../common/guards/assignment-section.guard';
import { EventType } from '../common/enums/event-type.enum';
import { UserRole } from '../common/enums/user-role.enum';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { SpecialMeetingService } from './special-meeting.service';
import {
  CreateSpecialMeetingDto,
  UpdateSpecialMeetingDto,
} from './dto/special-meeting.dto';

/**
 * A special meeting of a branch representative's visit (special-events R-12).
 * Written by those who write the weekend meeting and the Memorial: the
 * coordinator of the body of elders, his assistant and the administrator
 * (Lionel, 10 December 2026). Its sheet is read and filled through
 * `/memorial/:id`, the one machinery for both.
 */
const WRITERS = EVENT_TYPE_RESPONSIBILITY[EventType.SPECIAL];

@Controller('special-meetings')
@UseGuards(ResponsibilityGuard)
@RequireResponsibility(...WRITERS)
export class SpecialMeetingController {
  constructor(private readonly service: SpecialMeetingService) {}

  @Post()
  create(
    @TenantId() tenantId: string,
    @Body() dto: CreateSpecialMeetingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const { visitId, ...input } = dto;
    return this.service.create(
      tenantId,
      visitId,
      input,
      user.id,
      user.role === UserRole.ADMIN,
    );
  }

  @Patch(':id')
  update(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSpecialMeetingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.update(tenantId, id, dto, user.id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.remove(
      tenantId,
      id,
      user.role === UserRole.ADMIN,
      user.id,
    );
  }

  /** Undo of the removal. */
  @Post(':id/restore')
  restore(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.restore(tenantId, id, user.id);
  }
}

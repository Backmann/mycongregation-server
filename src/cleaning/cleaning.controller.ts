import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CleaningService } from './cleaning.service';
import { SetCleaningSlotDto } from './dto/set-cleaning-slot.dto';
import { ClearCleaningSlotDto } from './dto/clear-cleaning-slot.dto';
import { QueryCleaningDto } from './dto/query-cleaning.dto';
import { QueryCleaningRangeDto } from './dto/query-cleaning-range.dto';
import { PlanThoroughDto } from './dto/plan-thorough.dto';
import { FillCleaningDto } from './dto/fill-cleaning.dto';
import { FillPreviewDto } from './dto/fill-preview.dto';
import { MarkThoroughDoneDto } from './dto/mark-thorough-done.dto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { TenantId } from '../common/decorators/tenant-id.decorator';
import { RequireResponsibility } from '../common/decorators/require-responsibility.decorator';
import { ResponsibilityGuard } from '../common/guards/responsibility.guard';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';

/**
 * Kingdom Hall cleaning schedule. Reading is open to any authenticated member;
 * editing requires the cleaning_coordinator responsibility (admins always
 * pass, per the permission matrix).
 */
@Controller('cleaning')
export class CleaningController {
  constructor(private readonly service: CleaningService) {}

  /**
   * Many weeks at once, for a screen that shows more than one. Rows only —
   * see getRange on the service for why the round-robin hint stays behind.
   */
  @Get('range')
  getRange(
    @TenantId() congregationId: string,
    @Query() query: QueryCleaningRangeDto,
  ) {
    return this.service.getRange(
      congregationId,
      query.weekStart,
      query.weekEnd,
    );
  }

  @Get()
  getWeek(
    @TenantId() congregationId: string,
    @Query() query: QueryCleaningDto,
  ) {
    return this.service.getWeek(congregationId, query.weekStart);
  }

  @Put()
  @UseGuards(ResponsibilityGuard)
  @RequireResponsibility(ResponsibilityType.CLEANING_COORDINATOR)
  setSlot(@TenantId() congregationId: string, @Body() dto: SetCleaningSlotDto) {
    return this.service.setSlot(congregationId, dto);
  }

  /**
   * Set/clear the day the group plans to do the weekly thorough cleaning.
   * Permission is checked in the service (coordinator, admin, or the overseer
   * of the assigned group), so no ResponsibilityGuard here.
   */
  @Patch('thorough-plan')
  planThorough(
    @TenantId() congregationId: string,
    @Body() dto: PlanThoroughDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.planThorough(congregationId, dto, user);
  }

  /**
   * Set/clear the date and time of the general (annual) cleaning. Permission
   * is checked in the service (coordinator or admin only).
   */
  @Patch('general-plan')
  planGeneral(
    @TenantId() congregationId: string,
    @Body() dto: PlanThoroughDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.planGeneral(congregationId, dto, user);
  }

  /**
   * «Убрано», or taken back (cleaning R-06). Permission in the service:
   * anybody of the assigned group, its leaders, the coordinator, an admin.
   */
  @Patch('thorough-done')
  markThoroughDone(
    @TenantId() congregationId: string,
    @Body() dto: MarkThoroughDoneDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.markThoroughDone(congregationId, dto, user);
  }

  /** «Заполнить квартал»: what it would write, nothing written (R-05). */
  @Get('fill-preview')
  @UseGuards(ResponsibilityGuard)
  @RequireResponsibility(ResponsibilityType.CLEANING_COORDINATOR)
  fillPreview(
    @TenantId() congregationId: string,
    @Query() query: FillPreviewDto,
  ) {
    return this.service.fillPreview(congregationId, query.from);
  }

  /** «Заполнить квартал»: writes what was kept, into empty weeks only. */
  @Post('fill')
  @UseGuards(ResponsibilityGuard)
  @RequireResponsibility(ResponsibilityType.CLEANING_COORDINATOR)
  fill(@TenantId() congregationId: string, @Body() dto: FillCleaningDto) {
    return this.service.fill(congregationId, dto);
  }

  @Delete()
  @UseGuards(ResponsibilityGuard)
  @RequireResponsibility(ResponsibilityType.CLEANING_COORDINATOR)
  @HttpCode(HttpStatus.NO_CONTENT)
  clearSlot(
    @TenantId() congregationId: string,
    @Query() query: ClearCleaningSlotDto,
  ) {
    return this.service.clearSlot(
      congregationId,
      query.weekStartDate,
      query.slotType,
    );
  }
}

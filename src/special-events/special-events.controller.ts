import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SpecialEventsService } from './special-events.service';
import { CreateSpecialEventDto } from './dto/create-special-event.dto';
import { UpdateSpecialEventDto } from './dto/update-special-event.dto';
import { QuerySpecialEventsDto } from './dto/query-special-events.dto';
import { MarkCleaningDoneDto } from './dto/mark-cleaning-done.dto';
import { UpdateAccommodationDto } from './dto/update-accommodation.dto';
import { QueryBusyDto } from './dto/query-busy.dto';
import { QueryInvitedCountDto } from './dto/query-invited-count.dto';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { TenantId } from '../common/decorators/tenant-id.decorator';
import { RequireResponsibility } from '../common/decorators/require-responsibility.decorator';
import { ResponsibilityGuard } from '../common/guards/responsibility.guard';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { StageAllowed } from '../common/stage';

/**
 * Congregation special events (assemblies, conventions, the Memorial, circuit
 * overseer / branch representative visits, etc.). Reading is open to any
 * authenticated member (where the circuit overseer stays only for those who
 * arrange the visit, the bin only for keepers); creating and editing requires
 * the body_coordinator responsibility (admins always pass).
 */
@Controller('special-events')
export class SpecialEventsController {
  constructor(private readonly service: SpecialEventsService) {}

  // The stage screen reads this (common/stage.ts).
  @StageAllowed()
  @Get()
  list(
    @TenantId() tenantId: string,
    @Query() query: QuerySpecialEventsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.findAll(tenantId, query, user);
  }

  /**
   * Who of the invited is busy on which days (10 November 2026): for the
   * pickers of those who plan meetings, duties and field service. Not the
   * event — only who, when and its kind. Anyone else gets an empty list.
   */
  @Get('busy')
  busy(
    @TenantId() tenantId: string,
    @Query() query: QueryBusyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.busyFor(tenantId, user, query.from, query.to);
  }

  /**
   * How many would be invited to an event of this kind on this day — for the
   * form, before it is saved (28 December 2026).
   */
  @Get('invited-count')
  @UseGuards(ResponsibilityGuard)
  @RequireResponsibility(ResponsibilityType.BODY_COORDINATOR)
  invitedCount(
    @TenantId() tenantId: string,
    @Query() query: QueryInvitedCountDto,
  ) {
    return this.service.invitedCountFor(tenantId, query.type, query.date);
  }

  @Get(':id')
  findOne(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.findOneFor(tenantId, id, user);
  }

  // The cleaning coordinator passes the guard for the general cleaning, the
  // service overseer and his assistant for the campaign; the service lets
  // each keep that kind only (assertKeeps, R-09, Memorial R-40).
  @Post()
  @UseGuards(ResponsibilityGuard)
  @RequireResponsibility(
    ResponsibilityType.BODY_COORDINATOR,
    ResponsibilityType.CLEANING_COORDINATOR,
    ResponsibilityType.SERVICE_OVERSEER,
    ResponsibilityType.SERVICE_OVERSEER_ASSISTANT,
  )
  create(
    @TenantId() tenantId: string,
    @Body() dto: CreateSpecialEventDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.create(tenantId, dto, user);
  }

  @Patch(':id')
  @UseGuards(ResponsibilityGuard)
  @RequireResponsibility(
    ResponsibilityType.BODY_COORDINATOR,
    ResponsibilityType.CLEANING_COORDINATOR,
    ResponsibilityType.SERVICE_OVERSEER,
    ResponsibilityType.SERVICE_OVERSEER_ASSISTANT,
  )
  update(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSpecialEventDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.update(tenantId, id, dto, user);
  }

  /**
   * Where the circuit overseer stays. Open also to the service overseer and
   * his assistant: they arrange the visit schedule, where this is set.
   */
  @Patch(':id/accommodation')
  @UseGuards(ResponsibilityGuard)
  @RequireResponsibility(
    ResponsibilityType.BODY_COORDINATOR,
    ResponsibilityType.SERVICE_OVERSEER,
    ResponsibilityType.SERVICE_OVERSEER_ASSISTANT,
  )
  updateAccommodation(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAccommodationDto,
  ) {
    return this.service.updateAccommodation(tenantId, id, dto);
  }

  /**
   * «Убрано» after a general cleaning (cleaning R-12). Who may: checked in
   * the service, by the rule of who keeps the general cleaning.
   */
  @Patch(':id/cleaning-done')
  @UseGuards(ResponsibilityGuard)
  @RequireResponsibility(
    ResponsibilityType.CLEANING_COORDINATOR,
    ResponsibilityType.BODY_COORDINATOR,
  )
  markCleaningDone(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MarkCleaningDoneDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.markCleaningDone(tenantId, id, dto, user);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(ResponsibilityGuard)
  @RequireResponsibility(
    ResponsibilityType.BODY_COORDINATOR,
    ResponsibilityType.CLEANING_COORDINATOR,
    ResponsibilityType.SERVICE_OVERSEER,
    ResponsibilityType.SERVICE_OVERSEER_ASSISTANT,
  )
  remove(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.remove(tenantId, id, user);
  }

  @Post(':id/restore')
  @UseGuards(ResponsibilityGuard)
  @RequireResponsibility(
    ResponsibilityType.BODY_COORDINATOR,
    ResponsibilityType.CLEANING_COORDINATOR,
    ResponsibilityType.SERVICE_OVERSEER,
    ResponsibilityType.SERVICE_OVERSEER_ASSISTANT,
  )
  restore(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.restore(tenantId, id, user);
  }
}

import {
  Body,
  Controller,
  Get,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { ConductLiveService } from './conduct-live.service';
import { conductKind } from '../common/conduct-kind';
import {
  DEVICE_ID_RE,
  GuestStaysDto,
  TakeConductLiveDto,
  WriteConductLiveDto,
} from './dto/conduct-live.dto';
import { StageAllowed } from '../common/stage';

/**
 * A midweek meeting while it runs. Who may read, write and take over is
 * decided in the service against that week's programme and duties — no role
 * here: the timekeeper may be any brother the duties name, a publisher too.
 *
 * Every answer carries `serverNow`, the clock the run's times are kept in.
 */
/** A device id from the query; anything else is no device (an app from before). */
function deviceOf(value: string | undefined): string | null {
  return value && DEVICE_ID_RE.test(value) ? value : null;
}

@Controller('conduct-live')
@UseGuards(RolesGuard)
export class ConductLiveController {
  constructor(private readonly service: ConductLiveService) {}

  /**
   * The rehearsal the stage screen shows when no meeting runs today (R-73),
   * with the week and meeting it rehearses — or null.
   */
  @StageAllowed()
  @Get('stage-practice')
  async stagePractice(@CurrentUser() user: AuthenticatedUser) {
    return {
      practice: await this.service.stagePractice(user, new Date()),
      serverNow: new Date().toISOString(),
    };
  }

  // The stage screen reads this (common/stage.ts).
  @StageAllowed()
  @Get()
  async find(
    @CurrentUser() user: AuthenticatedUser,
    @Query('week') week: string,
    @Query('kind') kind?: string,
    @Query('device') device?: string,
    @Query('practice') practice?: string,
  ) {
    const { live, roles } = await this.service.find(
      user,
      week,
      new Date(),
      conductKind(kind),
      deviceOf(device),
      practice === '1' || practice === 'true',
    );
    // Asked only once find has let the asker in.
    const programmeStamp = await this.service.programmeStamp(
      user.congregationId,
      week,
      conductKind(kind),
    );
    return {
      live,
      roles,
      programmeStamp,
      serverNow: new Date().toISOString(),
    };
  }

  @Put()
  async write(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: WriteConductLiveDto,
  ) {
    const live = await this.service.write(
      user,
      dto.weekStartDate,
      dto.epoch,
      dto.state,
      new Date(),
      conductKind(dto.eventType),
      dto.deviceId ?? null,
      dto.practice,
    );
    return { live, serverNow: new Date().toISOString() };
  }

  /** Whether the guest speaker stays for the closing prayer (R-87). */
  @Put('guest-stays')
  async guestStays(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: GuestStaysDto,
  ) {
    return this.service.guestStays(
      user,
      dto.weekStartDate,
      dto.stays,
      dto.about,
    );
  }

  @Post('take')
  async take(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: TakeConductLiveDto,
  ) {
    const live = await this.service.take(
      user,
      dto.weekStartDate,
      dto.state,
      new Date(),
      conductKind(dto.eventType),
      dto.deviceId ?? null,
      dto.practice,
      dto.seenUpdatedAt ? new Date(dto.seenUpdatedAt) : null,
    );
    return { live, serverNow: new Date().toISOString() };
  }
}

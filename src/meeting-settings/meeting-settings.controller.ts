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
  UseGuards,
} from '@nestjs/common';
import { MeetingSettingsService } from './meeting-settings.service';
import { UpsertMeetingSettingsDto } from './dto/upsert-meeting-settings.dto';
import { UpdateCongregationDto } from './dto/update-congregation.dto';
import { TenantId } from '../common/decorators/tenant-id.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { UserRole } from '../common/enums/user-role.enum';
import { StageAllowed } from '../common/stage';

@Controller('meeting-settings')
@UseGuards(RolesGuard)
export class MeetingSettingsController {
  constructor(private readonly service: MeetingSettingsService) {}

  // The stage screen reads this (common/stage.ts).
  @StageAllowed()
  @Get()
  overview(@TenantId() tenantId: string) {
    return this.service.overview(tenantId);
  }

  @Roles(UserRole.ADMIN)
  @Patch('congregation')
  updateCongregation(
    @TenantId() tenantId: string,
    @Body() dto: UpdateCongregationDto,
  ) {
    return this.service.updateCongregation(tenantId, dto);
  }

  @Roles(UserRole.ADMIN)
  @Post()
  upsert(@TenantId() tenantId: string, @Body() dto: UpsertMeetingSettingsDto) {
    return this.service.upsert(tenantId, dto);
  }

  /** What the save would change in weeks already begun (nothing is saved). */
  @Roles(UserRole.ADMIN)
  @Post('impact')
  @HttpCode(HttpStatus.OK)
  impact(@TenantId() tenantId: string, @Body() dto: UpsertMeetingSettingsDto) {
    return this.service.impact(tenantId, dto);
  }

  @Roles(UserRole.ADMIN)
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@TenantId() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(tenantId, id);
  }

  /** «Отменить» after a delete: the same version, if not yet in force. */
  @Roles(UserRole.ADMIN)
  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  restore(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.restore(tenantId, id);
  }
}

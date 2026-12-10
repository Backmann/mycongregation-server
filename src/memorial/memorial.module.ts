import { MEMORIAL_CHANGES } from './memorial-changes';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MemorialService } from './memorial.service';
import { MemorialController } from './memorial.controller';
import { SpecialMeetingService } from './special-meeting.service';
import { SpecialMeetingController } from './special-meeting.controller';
import { MemorialItem } from '../entities/memorial-item.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { Duty } from '../entities/duty.entity';
import { Publisher } from '../entities/publisher.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { CongregationClockModule } from '../common/congregation-clock.module';

@Module({
  imports: [
    // Responsibility: the writers are the Memorial's section (21 November 2026).
    TypeOrmModule.forFeature([
      MemorialItem,
      SpecialEvent,
      Duty,
      Publisher,
      Responsibility,
    ]),
    AuditLogModule,
    CongregationClockModule,
    NotificationsModule,
  ],
  controllers: [MemorialController, SpecialMeetingController],
  providers: [
    MemorialService,
    SpecialMeetingService,
    { provide: MEMORIAL_CHANGES, useExisting: MemorialService },
  ],
  exports: [MemorialService, SpecialMeetingService, MEMORIAL_CHANGES],
})
export class MemorialModule {}

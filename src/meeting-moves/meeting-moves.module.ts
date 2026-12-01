import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { CongregationClockModule } from '../common/congregation-clock.module';
import { MeetingMove } from '../entities/meeting-move.entity';
import { MeetingSettings } from '../entities/meeting-settings.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { MeetingAttendance } from '../entities/meeting-attendance.entity';
import { Absence } from '../entities/absence.entity';
import { MeetingMovesController } from './meeting-moves.controller';
import { MeetingMovesService } from './meeting-moves.service';
import { MeetingMoveNotificationsService } from './meeting-move-notifications.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { User } from '../entities/user.entity';
import { Publisher } from '../entities/publisher.entity';
import { Assignment } from '../entities/assignment.entity';
import { Duty } from '../entities/duty.entity';

@Module({
  imports: [
    AuditLogModule,
    CongregationClockModule,
    NotificationsModule,
    TypeOrmModule.forFeature([
      User,
      Publisher,
      Assignment,
      Duty,
      MeetingMove,
      MeetingSettings,
      SpecialEvent,
      Responsibility,
      MeetingAttendance,
      Absence,
    ]),
  ],
  controllers: [MeetingMovesController],
  providers: [MeetingMovesService, MeetingMoveNotificationsService],
  // The notices read who has what at a meeting (not-held, 1 December 2026).
  exports: [MeetingMovesService, MeetingMoveNotificationsService],
})
export class MeetingMovesModule {}

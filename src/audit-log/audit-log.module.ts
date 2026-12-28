import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLog } from '../entities/audit-log.entity';
import { Publisher } from '../entities/publisher.entity';
import { User } from '../entities/user.entity';
import { Assignment } from '../entities/assignment.entity';
import { Duty } from '../entities/duty.entity';
import { CleaningAssignment } from '../entities/cleaning-assignment.entity';
import { FieldServiceMeeting } from '../entities/field-service-meeting.entity';
import { PublicTalk } from '../entities/public-talk.entity';
import { ServiceGroup } from '../entities/service-group.entity';
import { ExternalCongregation } from '../entities/external-congregation.entity';
import { VisitingSpeaker } from '../entities/visiting-speaker.entity';
import { ElderTask } from '../entities/elder-task.entity';
import { ReportSnapshot } from '../entities/report-snapshot.entity';
import { MeetingAttendance } from '../entities/meeting-attendance.entity';
import { WeekRulesModule } from '../common/week-rules.module';
import { AuditLogService } from './audit-log.service';
import { JournalService } from './journal.service';
import { JournalController } from './journal.controller';

@Module({
  imports: [
    // On which day the meeting an entry names was really held.
    WeekRulesModule,
    TypeOrmModule.forFeature([
      AuditLog,
      Publisher,
      User,
      // Read-only, and only to answer "which one" for a journal entry.
      Assignment,
      Duty,
      CleaningAssignment,
      FieldServiceMeeting,
      PublicTalk,
      ServiceGroup,
      ExternalCongregation,
      VisitingSpeaker,
      ElderTask,
      ReportSnapshot,
      MeetingAttendance,
    ]),
  ],
  controllers: [JournalController],
  providers: [AuditLogService, JournalService],
  exports: [AuditLogService, JournalService],
})
export class AuditLogModule {}

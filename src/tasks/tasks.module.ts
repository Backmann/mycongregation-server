import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ElderTask } from '../entities/elder-task.entity';
import { EldersMeeting } from '../entities/elders-meeting.entity';
import { TasksService } from './tasks.service';
import { TasksController } from './tasks.controller';
import { Publisher } from '../entities/publisher.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { TaskAddresseesService } from './task-addressees.service';
import { Congregation } from '../entities/congregation.entity';
import { ElderTaskCalendarLog } from '../entities/elder-task-calendar-log.entity';
import { CalendarTasksService } from './calendar-tasks.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { TaskRemindersService } from './task-reminders.service';
import { EldersMeetingItem } from '../entities/elders-meeting-item.entity';
import { AgendaItemsService } from './agenda-items.service';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { CongregationClockModule } from '../common/congregation-clock.module';

import { InactiveHoldsService } from './inactive-holds.service';
import { AdminNotElderService } from './admin-not-elder.service';
import { MemorialDetailsService } from './memorial-details.service';
import { MemorialCampaignService } from './memorial-campaign.service';
import { SpecialEvent } from '../entities/special-event.entity';
import { PossibleDuplicateService } from './possible-duplicate.service';
import { PublisherDistinctPair } from '../entities/publisher-distinct-pair.entity';
import { User } from '../entities/user.entity';
import { Assignment } from '../entities/assignment.entity';
import { Duty } from '../entities/duty.entity';
import { CartAssignment } from '../entities/cart-assignment.entity';
import { FieldServiceMeeting } from '../entities/field-service-meeting.entity';
import { ServiceGroup } from '../entities/service-group.entity';
import { TalkExchange } from '../entities/talk-exchange.entity';

@Module({
  imports: [
    CongregationClockModule,
    NotificationsModule,
    // The agenda writes to the journal now — and a service can only be
    // injected if its module is imported. Nothing caught this: the tests build
    // the service by hand, and the compiler sees only types. It showed itself
    // where such things always do, at the first start after deploying.
    AuditLogModule,
    TypeOrmModule.forFeature([
      ElderTask,
      EldersMeeting,
      Publisher,
      Responsibility,
      Congregation,
      ElderTaskCalendarLog,
      EldersMeetingItem,
      Assignment,
      Duty,
      CartAssignment,
      FieldServiceMeeting,
      ServiceGroup,
      TalkExchange,
      User,
      PublisherDistinctPair,
      SpecialEvent,
    ]),
  ],
  controllers: [TasksController],
  providers: [
    TasksService,
    TaskAddresseesService,
    CalendarTasksService,
    TaskRemindersService,
    AgendaItemsService,
    InactiveHoldsService,
    AdminNotElderService,
    PossibleDuplicateService,
    MemorialDetailsService,
    MemorialCampaignService,
  ],
  exports: [
    MemorialDetailsService,
    MemorialCampaignService,
    InactiveHoldsService,
    AdminNotElderService,
    PossibleDuplicateService,
    TasksService,
    TaskAddresseesService,
    CalendarTasksService,
    TaskRemindersService,
    AgendaItemsService,
  ],
})
export class TasksModule {}

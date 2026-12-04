import { Module } from '@nestjs/common';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { CongregationClockModule } from '../common/congregation-clock.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { VisitingSpeaker } from '../entities/visiting-speaker.entity';
import { TalkExchange } from '../entities/talk-exchange.entity';
import { Assignment } from '../entities/assignment.entity';
import { VisitingSpeakerDistinctPair } from '../entities/visiting-speaker-distinct-pair.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { SpecialEvent } from '../entities/special-event.entity';
import { VisitingSpeakersService } from './visiting-speakers.service';
import { VisitingSpeakersController } from './visiting-speakers.controller';
import { Publisher } from '../entities/publisher.entity';
import { OurRepertoireService } from './our-repertoire.service';
import { OurRepertoireController } from './our-repertoire.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      VisitingSpeaker,
      Responsibility,
      TalkExchange,
      Assignment,
      VisitingSpeakerDistinctPair,
      SpecialEvent,
      Publisher,
    ]),
    AuditLogModule,
    CongregationClockModule,
  ],
  controllers: [VisitingSpeakersController, OurRepertoireController],
  providers: [VisitingSpeakersService, OurRepertoireService],
  exports: [VisitingSpeakersService],
})
export class VisitingSpeakersModule {}

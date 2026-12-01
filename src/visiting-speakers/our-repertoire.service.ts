import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { AuditLogService } from '../audit-log/audit-log.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { UserRole } from '../common/enums/user-role.enum';
import { refusal } from '../common/errors/refusal';
import { Publisher } from '../entities/publisher.entity';
import { Responsibility } from '../entities/responsibility.entity';
import { VisitingSpeakersService } from './visiting-speakers.service';

/**
 * The repertoire of OUR brothers who give public talks (1 December 2026).
 *
 * The card had the field (publicTalkNumbers) since the beginning, but no
 * screen showed it and only the secretary could write it, through the whole
 * card: on the live site it was empty for all 9 speakers. The talk
 * coordinator saw only what the journal had recorded since May — one to six
 * talks a brother — and could not add the talk a brother has prepared but
 * not yet given.
 *
 * So the coordinator keeps it here, through a route that writes this one
 * field and nothing else of the card: the same people who keep the guest
 * speakers (admins, the body coordinator, the public talk coordinator and
 * his assistant). Each change is journalled, before and after.
 */
@Injectable()
export class OurRepertoireService {
  constructor(
    @InjectRepository(Publisher)
    private readonly publishers: Repository<Publisher>,
    @InjectRepository(Responsibility)
    private readonly responsibilities: Repository<Responsibility>,
    private readonly auditLog: AuditLogService,
  ) {}

  async set(
    tenantId: string,
    publisherId: string,
    talkNumbers: number[],
    user: AuthenticatedUser,
    previous?: number[],
  ): Promise<{ publisherId: string; talkNumbers: number[] }> {
    await this.assertKeeps(user);
    const card = await this.publishers.findOne({
      where: { id: publisherId, congregationId: tenantId, removedAt: IsNull() },
    });
    if (!card) throw new NotFoundException('Publisher not found');
    // One list, in order, each talk once — however the numbers came.
    const next = [...new Set(talkNumbers)].sort((a, b) => a - b);
    const before = [...(card.publicTalkNumbers ?? [])].sort((a, b) => a - b);
    const sorted = (xs: number[]) =>
      [...new Set(xs)].sort((a, b) => a - b).join(',');
    if (previous && sorted(previous) !== before.join(',')) {
      throw new ConflictException(
        refusal(
          'REPERTOIRE_CHANGED',
          'The repertoire was changed meanwhile; look at it again',
          { talkNumbers: before },
        ),
      );
    }
    if (before.join(',') !== next.join(',')) {
      await this.publishers.update(
        { id: card.id, congregationId: tenantId },
        { publicTalkNumbers: next },
      );
      await this.auditLog.logRawUpdate({
        tenantId,
        entityType: 'publisher',
        entityId: card.id,
        subjectId: card.id,
        actorUserId: user.id,
        changedFields: ['publicTalkNumbers'],
        before: { publicTalkNumbers: before.join(', ') },
        after: { publicTalkNumbers: next.join(', ') },
      });
    }
    return { publisherId: card.id, talkNumbers: next };
  }

  private async assertKeeps(user: AuthenticatedUser): Promise<void> {
    if (user.role === UserRole.ADMIN) return;
    const held = await this.responsibilities.count({
      where: {
        congregationId: user.congregationId,
        userId: user.id,
        type: In(VisitingSpeakersService.MANAGER_RESPONSIBILITIES),
      },
    });
    if (held === 0) {
      throw new ForbiddenException(
        refusal(
          'NEEDS_RESPONSIBILITY',
          "Only the public talk coordinator may keep a speaker's repertoire",
          {
            responsibilities: VisitingSpeakersService.MANAGER_RESPONSIBILITIES,
          },
        ),
      );
    }
  }
}

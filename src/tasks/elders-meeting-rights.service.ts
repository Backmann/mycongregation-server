import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Responsibility } from '../entities/responsibility.entity';
import { ResponsibilityType } from '../common/enums/responsibility-type.enum';
import { UserRole } from '../common/enums/user-role.enum';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';

/**
 * Who arranges the meeting of the body of elders: its coordinator, his
 * assistant, or an administrator (Lionel, 14 August 2026). The agenda that
 * these rights once also covered left the application on 1 December 2026;
 * the meeting stays as an appointment, and arranging it asks the same.
 */
@Injectable()
export class EldersMeetingRightsService {
  constructor(
    @InjectRepository(Responsibility)
    private readonly responsibilities: Repository<Responsibility>,
  ) {}

  async mayArrange(user: AuthenticatedUser): Promise<boolean> {
    if (user.role === UserRole.ADMIN) return true;
    const count = await this.responsibilities.count({
      where: [
        ResponsibilityType.BODY_COORDINATOR,
        ResponsibilityType.BODY_COORDINATOR_ASSISTANT,
      ].map((type) => ({
        congregationId: user.congregationId,
        userId: user.id,
        type,
      })),
    });
    return count > 0;
  }
}

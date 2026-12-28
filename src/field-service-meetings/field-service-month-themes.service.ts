import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { FieldServiceMonthTheme } from '../entities/field-service-month-theme.entity';
import { UpsertFieldServiceMonthThemeDto } from './dto/upsert-field-service-month-theme.dto';
import { AuditLogService } from '../audit-log/audit-log.service';

@Injectable()
export class FieldServiceMonthThemesService {
  constructor(
    @InjectRepository(FieldServiceMonthTheme)
    private readonly repo: Repository<FieldServiceMonthTheme>,
    private readonly auditLog: AuditLogService,
  ) {}

  list(congregationId: string): Promise<FieldServiceMonthTheme[]> {
    return this.repo.find({
      where: { congregationId },
      order: { year: 'ASC', month: 'ASC' },
    });
  }

  /**
   * Set (or clear) the theme for one month. A blank theme removes the row so
   * empty months don't accumulate; returns null in that case.
   */
  async upsert(
    congregationId: string,
    dto: UpsertFieldServiceMonthThemeDto,
  ): Promise<FieldServiceMonthTheme | null> {
    const existing = await this.repo.findOne({
      where: { congregationId, year: dto.year, month: dto.month },
    });
    const theme = dto.theme.trim();
    if (!theme) {
      if (existing) {
        const { id, theme: was } = existing;
        await this.repo.remove(existing);
        await this.log(congregationId, id, dto, was, null);
      }
      return null;
    }
    if (existing) {
      const was = existing.theme;
      existing.theme = theme;
      const kept = await this.repo.save(existing);
      await this.log(congregationId, kept.id, dto, was, theme);
      return kept;
    }
    const made = await this.repo.save(
      this.repo.create({
        congregationId,
        year: dto.year,
        month: dto.month,
        theme,
      }),
    );
    await this.log(congregationId, made.id, dto, null, theme);
    return made;
  }

  /** Which month, what it was and what it is (R-05). */
  private async log(
    tenantId: string,
    id: string,
    of: { year: number; month: number },
    before: string | null,
    after: string | null,
  ): Promise<void> {
    if (before === after) return;
    await this.auditLog.logFact({
      tenantId,
      entityType: 'field_service_theme',
      entityId: id,
      action: after === null ? 'DELETE' : before === null ? 'CREATE' : 'UPDATE',
      detail: {
        year: of.year,
        month: of.month,
        theme: after ?? before,
        ...(before !== null && after !== null ? { was: before } : {}),
      },
    });
  }
}

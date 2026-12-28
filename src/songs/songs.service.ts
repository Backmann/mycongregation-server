import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Song } from '../entities/song.entity';
import { CreateSongDto } from './dto/create-song.dto';
import { UpdateSongDto } from './dto/update-song.dto';
import { AuditLogService } from '../audit-log/audit-log.service';

export interface PaginatedResult<T> {
  data: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface BulkImportResult {
  parsed: number;
  created: number;
  updated: number;
  unchanged: number;
  invalid: number;
  examples: Array<{ number: number; title: string }>;
  /** The numbers that were not there before. */
  addedNumbers: number[];
  /** What changed, in both wordings, so the reader can see it is right. */
  renamed: Array<{ number: number; from: string; to: string }>;
  /**
   * Songs the congregation has that this list does not mention.
   *
   * The import only adds and updates; nothing is ever removed. So a songbook
   * that dropped a song left it standing, unchanged and unremarked — and the
   * screen said «unchanged», which was true of the row and misleading about
   * the songbook. Named here, and left to the reader to decide: removing a
   * song is a decision, not arithmetic.
   */
  missingNumbers: number[];
  /**
   * Lines that looked like a song and could not be read as one.
   *
   * The count alone was no use — the same silence that hid a missing week of
   * December for a year. Here they are, in the reader's own paste.
   */
  invalidLines: string[];
}

/** Header line of a pasted song block: "ПЕСНЯ 35" (RU), "SONG 35", "LIED 35". */
const SONG_HEADER = /^(?:ПЕСНЯ|ПІСНЯ|SONG|LIED)\s+(\d+)\s*(.*)$/i;

/**
 * Parses a pasted song list. Songs come in the JW two-line layout — a header
 * line ("ПЕСНЯ N") followed by the title on the next non-empty line — but an
 * inline form ("ПЕСНЯ N Title") is also accepted. Non-matching lines (e.g. the
 * "ПЕСНИ" heading or blank lines) are ignored. A matched header whose title is
 * missing / too long, or whose number is out of range, is counted as invalid.
 */
export function parseSongList(text: string): {
  items: Array<{ number: number; title: string }>;
  invalid: number;
  /** The offending lines themselves, so a refusal can be acted on. */
  invalidLines: string[];
} {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const items: Array<{ number: number; title: string }> = [];
  const invalidLines: string[] = [];
  let invalid = 0;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(SONG_HEADER);
    if (!m) continue;

    const number = parseInt(m[1], 10);
    let title = m[2].trim();

    if (!title) {
      // Title is on the following non-empty line (two-line layout).
      let j = i + 1;
      while (j < lines.length && !lines[j]) j++;
      const next = lines[j] || '';
      if (next && !SONG_HEADER.test(next)) {
        title = next;
        i = j;
      }
    }

    if (!title || number < 1 || number > 999 || title.length > 300) {
      invalid++;
      if (invalidLines.length < 20) invalidLines.push(lines[i]);
      continue;
    }

    items.push({ number, title });
  }

  return { items, invalid, invalidLines };
}

@Injectable()
export class SongsService {
  private readonly logger = new Logger(SongsService.name);

  constructor(
    @InjectRepository(Song)
    private readonly repo: Repository<Song>,
    private readonly auditLog: AuditLogService,
  ) {}

  /**
   * The songbook is one for every congregation; its changes stand in the
   * journal of the one whose elder made them (R-05).
   */
  private async logSong(
    tenantId: string,
    song: Song,
    before: Song | null,
  ): Promise<void> {
    const seen = (s: Song) => ({
      title: s.title,
      number: s.number,
      isActive: s.isActive,
      durationSec: s.durationSec ?? null,
    });
    if (!before) {
      await this.auditLog.logCreate({
        tenantId,
        entityType: 'song',
        entityId: song.id,
        after: seen(song),
      });
      return;
    }
    await this.auditLog.logUpdate({
      tenantId,
      entityType: 'song',
      entityId: song.id,
      before: seen(before),
      after: seen(song),
      fields: ['title', 'number', 'isActive', 'durationSec'],
    });
  }

  async list(params: {
    search?: string;
    includeInactive?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<PaginatedResult<Song>> {
    const limit = params.limit ?? 300;
    const offset = params.offset ?? 0;

    const qb = this.repo.createQueryBuilder('s');

    if (!params.includeInactive) {
      qb.andWhere('s.isActive = :active', { active: true });
    }

    if (params.search && params.search.trim()) {
      const search = params.search.trim();
      const numeric = parseInt(search, 10);
      if (!isNaN(numeric)) {
        qb.andWhere(
          '(s.title ILIKE :titleLike OR CAST(s.number AS TEXT) LIKE :numLike)',
          { titleLike: `%${search}%`, numLike: `${numeric}%` },
        );
      } else {
        qb.andWhere('s.title ILIKE :titleLike', { titleLike: `%${search}%` });
      }
    }

    qb.orderBy('s.number', 'ASC').skip(offset).take(limit);

    const [data, total] = await qb.getManyAndCount();
    return { data, total, limit, offset };
  }

  async getById(id: string): Promise<Song> {
    const song = await this.repo.findOne({ where: { id } });
    if (!song) throw new NotFoundException('Song not found');
    return song;
  }

  async create(tenantId: string, dto: CreateSongDto): Promise<Song> {
    const song = this.repo.create({
      number: dto.number,
      title: dto.title,
      isActive: dto.isActive ?? true,
      durationSec: dto.durationSec ?? null,
    });
    const saved = await this.repo.save(song);
    await this.logSong(tenantId, saved, null);
    return saved;
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateSongDto,
  ): Promise<Song> {
    const song = await this.getById(id);
    const before = { ...song };
    if (dto.number !== undefined) song.number = dto.number;
    if (dto.title !== undefined) song.title = dto.title;
    if (dto.isActive !== undefined) song.isActive = dto.isActive;
    if (dto.durationSec !== undefined) song.durationSec = dto.durationSec;
    const saved = await this.repo.save(song);
    await this.logSong(tenantId, saved, before);
    return saved;
  }

  async deactivate(tenantId: string, id: string): Promise<Song> {
    const song = await this.getById(id);
    const before = { ...song };
    song.isActive = false;
    const saved = await this.repo.save(song);
    await this.logSong(tenantId, saved, before);
    return saved;
  }

  async reactivate(tenantId: string, id: string): Promise<Song> {
    const song = await this.getById(id);
    const before = { ...song };
    song.isActive = true;
    const saved = await this.repo.save(song);
    await this.logSong(tenantId, saved, before);
    return saved;
  }

  async bulkImport(tenantId: string, text: string): Promise<BulkImportResult> {
    const { items, invalid, invalidLines } = parseSongList(text);

    let created = 0;
    let updated = 0;
    let unchanged = 0;
    const addedNumbers: number[] = [];
    const renamed: Array<{ number: number; from: string; to: string }> = [];

    for (const item of items) {
      const existing = await this.repo.findOne({
        where: { number: item.number },
      });
      if (existing) {
        if (existing.title !== item.title || !existing.isActive) {
          if (existing.title !== item.title) {
            // Both wordings, because «12 обновлено» is a number the reader
            // cannot check and «было … стало …» is something he can.
            renamed.push({
              number: item.number,
              from: existing.title,
              to: item.title,
            });
          }
          existing.title = item.title;
          existing.isActive = true;
          await this.repo.save(existing);
          updated++;
        } else {
          unchanged++;
        }
      } else {
        const song = this.repo.create({
          number: item.number,
          title: item.title,
          isActive: true,
        });
        await this.repo.save(song);
        created++;
        addedNumbers.push(item.number);
      }
    }

    this.logger.log(
      `Bulk import: parsed=${items.length}, created=${created}, ` +
        `updated=${updated}, unchanged=${unchanged}, invalid=${invalid}`,
    );

    if (created + updated > 0) {
      await this.auditLog.logFact({
        tenantId,
        entityType: 'song',
        entityId: tenantId,
        action: 'UPDATE',
        detail: { parsed: items.length, created, updated, unchanged },
      });
    }

    // What the congregation has that the pasted list never mentioned. Only
    // asked when something was actually imported: an empty paste must not
    // report the whole songbook as missing.
    let missingNumbers: number[] = [];
    if (items.length > 0) {
      const pasted = new Set(items.map((i) => i.number));
      const active = await this.repo.find({
        where: { isActive: true },
        select: { id: true, number: true },
        order: { number: 'ASC' },
      });
      missingNumbers = active
        .map((s) => s.number)
        .filter((n) => !pasted.has(n));
    }

    return {
      parsed: items.length,
      created,
      updated,
      unchanged,
      invalid,
      examples: items.slice(0, 5),
      addedNumbers,
      renamed,
      missingNumbers,
      invalidLines,
    };
  }
}

import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Undo stage 2 (3 December 2026): a deleted announcement, hall, circuit
 * overseer, place for public witnessing, schedule version not yet in force,
 * and a wiped meeting run («это была проба») are kept so «Отменить» brings
 * back the very row. Empty columns only; the uniqueness rules of these
 * tables count living rows, so a kept one never blocks a new one.
 */
const TABLES = [
  'meeting_announcements',
  'halls',
  'circuit_overseers',
  'cart_locations',
  'meeting_settings',
  'conduct_runs',
  'conduct_live',
];

/** Constraint name → its columns (they become partial unique indexes). */
const WEEKLY: [string, string, string][] = [
  [
    'conduct_runs',
    'UQ_conduct_runs_week',
    '"congregation_id", "week_start_date", "event_type", "room"',
  ],
  [
    'conduct_live',
    'UQ_conduct_live_week',
    '"congregation_id", "week_start_date", "event_type", "room", "practice"',
  ],
  [
    'meeting_settings',
    'uq_meeting_settings_cong_effective',
    '"congregation_id", "effective_from"',
  ],
];

export class SoftDeleteUndoStageTwo1953000000000 implements MigrationInterface {
  name = 'SoftDeleteUndoStageTwo1953000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of TABLES) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "deleted_at" timestamptz NULL`,
      );
    }
    for (const [table, name, cols] of WEEKLY) {
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP CONSTRAINT IF EXISTS "${name}"`,
      );
      await queryRunner.query(`DROP INDEX IF EXISTS "${name}"`);
      await queryRunner.query(
        `CREATE UNIQUE INDEX "${name}" ON "${table}" (${cols}) WHERE "deleted_at" IS NULL`,
      );
    }
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_meeting_announcements_source"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_meeting_announcements_source"
         ON "meeting_announcements" ("congregation_id", "source_key")
         WHERE "source_key" IS NOT NULL AND "deleted_at" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Rows deleted while the column lived are gone for good with it.
    for (const table of TABLES) {
      await queryRunner.query(
        `DELETE FROM "${table}" WHERE "deleted_at" IS NOT NULL`,
      );
    }
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_meeting_announcements_source"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_meeting_announcements_source"
         ON "meeting_announcements" ("congregation_id", "source_key")
         WHERE "source_key" IS NOT NULL`,
    );
    for (const [table, name, cols] of WEEKLY) {
      await queryRunner.query(`DROP INDEX IF EXISTS "${name}"`);
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD CONSTRAINT "${name}" UNIQUE (${cols})`,
      );
    }
    for (const table of TABLES) {
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN IF EXISTS "deleted_at"`,
      );
    }
  }
}

import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A question deleted from the elders' agenda is kept (1 December 2026), so
 * that «Отменить» brings back the very item — its words, place and task —
 * which the journal, by design, never holds. Only an empty column; the
 * nightly retention erases a deleted item after 30 days.
 */
export class SoftDeleteAgendaItems1949000000000 implements MigrationInterface {
  name = 'SoftDeleteAgendaItems1949000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "elders_meeting_items" ADD COLUMN IF NOT EXISTS "deleted_at" timestamptz NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Items deleted while the column lived are gone for good with it.
    await queryRunner.query(
      `DELETE FROM "elders_meeting_items" WHERE "deleted_at" IS NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "elders_meeting_items" DROP COLUMN IF EXISTS "deleted_at"`,
    );
  }
}

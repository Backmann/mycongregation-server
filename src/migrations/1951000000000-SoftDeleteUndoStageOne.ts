import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Undo stage 1 (2 December 2026): a deleted elders' task, past pioneer spell
 * and «do not call» address are kept, so that «Отменить» brings back the very
 * row — a task's words and a spell's months exist nowhere else, the journal
 * holding neither. Only an empty column each; the nightly retention erases a
 * deleted row after 30 days.
 */
export class SoftDeleteUndoStageOne1951000000000 implements MigrationInterface {
  name = 'SoftDeleteUndoStageOne1951000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of [
      'elder_tasks',
      'pioneer_spells',
      'territory_no_calls',
    ]) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "deleted_at" timestamptz NULL`,
      );
    }
    // One turn of a reminder the app raises is one task — among the living.
    // A deleted one must not hold its turn: before, a delete erased it and
    // the app could raise it again; a kept row would make that insert fail.
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_elder_tasks_kind_period"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_elder_tasks_kind_period"
         ON "elder_tasks" ("congregation_id", "kind", "kind_period")
         WHERE "kind" IS NOT NULL AND "deleted_at" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_elder_tasks_kind_period"`,
    );
    // Rows deleted while the column lived are gone for good with it.
    for (const table of [
      'elder_tasks',
      'pioneer_spells',
      'territory_no_calls',
    ]) {
      await queryRunner.query(
        `DELETE FROM "${table}" WHERE "deleted_at" IS NOT NULL`,
      );
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN IF EXISTS "deleted_at"`,
      );
    }
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_elder_tasks_kind_period"
         ON "elder_tasks" ("congregation_id", "kind", "kind_period")
         WHERE "kind" IS NOT NULL`,
    );
  }
}

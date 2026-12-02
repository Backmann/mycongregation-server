import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Undo for a removed S-13 line (2 December 2026): the line is kept for a
 * day so «Отменить» can give it back with its walk marks. The two rules of
 * the table — one open line per territory, no two lines over the same days —
 * count living lines only; a kept line must not stop the right one from
 * being entered.
 */
async function hasOverlapRule(q: QueryRunner): Promise<boolean> {
  const rows = (await q.query(
    `SELECT 1 FROM pg_constraint WHERE conname = 'territory_assignments_no_overlap'`,
  )) as unknown[];
  return rows.length > 0;
}

export class SoftDeleteTerritoryLines1952000000000 implements MigrationInterface {
  name = 'SoftDeleteTerritoryLines1952000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "territory_assignments" ADD COLUMN IF NOT EXISTS "deleted_at" timestamptz NULL`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_territory_assignments_open"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_territory_assignments_open"
         ON "territory_assignments" ("territory_id")
         WHERE "completed_on" IS NULL AND "returned_on" IS NULL AND "deleted_at" IS NULL`,
    );
    // Only where it stands: 1931800000000 left it out on a database whose
    // lines overlapped, and that choice is kept.
    if (await hasOverlapRule(queryRunner)) {
      await queryRunner.query(
        `ALTER TABLE "territory_assignments" DROP CONSTRAINT "territory_assignments_no_overlap"`,
      );
      await queryRunner.query(
        `ALTER TABLE "territory_assignments"
           ADD CONSTRAINT "territory_assignments_no_overlap"
           EXCLUDE USING gist (
             territory_id WITH =,
             daterange(assigned_on, COALESCE(completed_on, returned_on), '[)') WITH &&
           ) WHERE ("deleted_at" IS NULL)`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Lines removed while the column lived are gone for good with it.
    await queryRunner.query(
      `DELETE FROM "territory_assignments" WHERE "deleted_at" IS NOT NULL`,
    );
    if (await hasOverlapRule(queryRunner)) {
      await queryRunner.query(
        `ALTER TABLE "territory_assignments" DROP CONSTRAINT "territory_assignments_no_overlap"`,
      );
      await queryRunner.query(
        `ALTER TABLE "territory_assignments"
           ADD CONSTRAINT "territory_assignments_no_overlap"
           EXCLUDE USING gist (
             territory_id WITH =,
             daterange(assigned_on, COALESCE(completed_on, returned_on), '[)') WITH &&
           )`,
      );
    }
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_territory_assignments_open"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_territory_assignments_open"
         ON "territory_assignments" ("territory_id")
         WHERE "completed_on" IS NULL AND "returned_on" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "territory_assignments" DROP COLUMN IF EXISTS "deleted_at"`,
    );
  }
}

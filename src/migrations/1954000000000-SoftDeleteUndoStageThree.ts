import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Undo stage 3 (3 December 2026, R-11): a business taken off a business
 * territory's list, a territory's division for a day, and a proposal of
 * the re-cutting draft are kept, so «Отменить» brings back the very row —
 * with the visit marks, the streets each group took, the brothers'
 * remarks. Empty columns only; a day's division counts living rows, so a
 * kept one never blocks dividing again.
 */
const TABLES = [
  'territory_businesses',
  'territory_splits',
  'territory_recut_proposals',
];

export class SoftDeleteUndoStageThree1954000000000 implements MigrationInterface {
  name = 'SoftDeleteUndoStageThree1954000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of TABLES) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "deleted_at" timestamptz NULL`,
      );
    }
    await queryRunner.query(
      `ALTER TABLE "territory_splits" DROP CONSTRAINT IF EXISTS "UQ_territory_splits_day"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_territory_splits_day"`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_territory_splits_day" ON "territory_splits" ("assignment_id", "day") WHERE "deleted_at" IS NULL`,
    );
    // A place of the map listed once among the living: a kept one must not
    // stop adding it again from the map.
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_territory_businesses_osm"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_territory_businesses_osm" ON "territory_businesses" ("territory_id", "osm_id") WHERE "osm_id" IS NOT NULL AND "deleted_at" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Rows removed while the column lived are gone for good with it.
    for (const table of TABLES) {
      await queryRunner.query(
        `DELETE FROM "${table}" WHERE "deleted_at" IS NOT NULL`,
      );
    }
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_territory_splits_day"`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_territory_splits_day" ON "territory_splits" ("assignment_id", "day")`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_territory_businesses_osm"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_territory_businesses_osm" ON "territory_businesses" ("territory_id", "osm_id") WHERE "osm_id" IS NOT NULL`,
    );
    for (const table of TABLES) {
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN IF EXISTS "deleted_at"`,
      );
    }
  }
}

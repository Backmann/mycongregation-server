import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * «Помню только месяц» (4 December 2026, reconciling lines brought over from
 * paper): the day a territory was worked or handed back is known only to the
 * month. The line keeps the first day of that month — the earlier day, so the
 * territory comes back to be given out sooner rather than later — and this
 * flag, so the S-13 and the screens say «янв. 2025», not a day nobody knows.
 *
 * One column with a default; nothing is rewritten. Down drops it: lines saved
 * meanwhile keep their first-of-the-month day and read as an exact day.
 */
export class TerritoryEndedMonthOnly1957000000000 implements MigrationInterface {
  name = 'TerritoryEndedMonthOnly1957000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "territory_assignments"
        ADD COLUMN IF NOT EXISTS "ended_month_only" boolean NOT NULL DEFAULT false
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "territory_assignments" DROP COLUMN IF EXISTS "ended_month_only"`,
    );
  }
}

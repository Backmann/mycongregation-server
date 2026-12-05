import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * «Убрано» for the weekly cleaning (cleaning R-06, 5 December 2026): when,
 * by whom, and what ran out. Three nullable columns — every row that exists
 * reads as «not marked», which is what it is.
 */
export class CleaningDoneMark1958000000000 implements MigrationInterface {
  name = 'CleaningDoneMark1958000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "cleaning_assignments" ADD COLUMN IF NOT EXISTS "done_at" TIMESTAMPTZ NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "cleaning_assignments" ADD COLUMN IF NOT EXISTS "done_by_user_id" UUID NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "cleaning_assignments" ADD COLUMN IF NOT EXISTS "shortage" VARCHAR(300) NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "cleaning_assignments" DROP COLUMN IF EXISTS "shortage"`,
    );
    await queryRunner.query(
      `ALTER TABLE "cleaning_assignments" DROP COLUMN IF EXISTS "done_by_user_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "cleaning_assignments" DROP COLUMN IF EXISTS "done_at"`,
    );
  }
}

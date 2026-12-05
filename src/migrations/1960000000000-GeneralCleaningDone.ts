import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * «Убрано» for the general cleaning (cleaning R-12, 5 December 2026): three
 * nullable columns on the events — every event that exists reads «not
 * marked», which it is.
 */
export class GeneralCleaningDone1960000000000 implements MigrationInterface {
  name = 'GeneralCleaningDone1960000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "special_events" ADD COLUMN IF NOT EXISTS "cleaning_done_at" TIMESTAMPTZ NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "special_events" ADD COLUMN IF NOT EXISTS "cleaning_done_by_user_id" UUID NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "special_events" ADD COLUMN IF NOT EXISTS "cleaning_shortage" VARCHAR(300) NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const c of [
      'cleaning_shortage',
      'cleaning_done_by_user_id',
      'cleaning_done_at',
    ])
      await queryRunner.query(
        `ALTER TABLE "special_events" DROP COLUMN IF EXISTS "${c}"`,
      );
  }
}

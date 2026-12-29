import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The brother chosen as the SECOND for the weekend's closing prayer (R-88,
 * 29 December 2026): a nullable column, filled for the weeks that already
 * have one behind a guest speaker.
 *
 * @old-server-safe: a new nullable column the old server neither reads nor
 * writes; the UPDATE touches that column alone.
 */
export class SecondPrayer1970000000000 implements MigrationInterface {
  name = 'SecondPrayer1970000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "assignments" ADD COLUMN IF NOT EXISTS "second_publisher_id" UUID`,
    );
    await queryRunner.query(
      `UPDATE "assignments" p
          SET "second_publisher_id" = p."publisher_id"
         FROM "assignments" t
        WHERE p."part_key" = 'weekend_closing_prayer'
          AND p."week_start_date" >= '2026-12-28'
          AND p."publisher_id" IS NOT NULL
          AND p."deleted_at" IS NULL
          AND t."congregation_id" = p."congregation_id"
          AND t."week_start_date" = p."week_start_date"
          AND t."part_key" = 'public_talk_speaker'
          AND t."deleted_at" IS NULL
          AND t."publisher_id" IS NULL
          AND COALESCE(TRIM(t."speaker_name"), '') <> ''`,
    );
    await queryRunner.query(
      `ALTER TABLE "assignments"
         ADD CONSTRAINT "FK_assignments_second_publisher"
         FOREIGN KEY ("second_publisher_id") REFERENCES "publishers"("id")
         ON DELETE SET NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "assignments" DROP CONSTRAINT IF EXISTS "FK_assignments_second_publisher"`,
    );
    await queryRunner.query(
      `ALTER TABLE "assignments" DROP COLUMN IF EXISTS "second_publisher_id"`,
    );
  }
}

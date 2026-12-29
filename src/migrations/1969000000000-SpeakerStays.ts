import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Whether the guest speaker stays to say the weekend's closing prayer, and
 * about which guest it was said (R-87, 29 December 2026). Two nullable
 * columns; the server before this one neither reads nor writes them.
 */
export class SpeakerStays1969000000000 implements MigrationInterface {
  name = 'SpeakerStays1969000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "assignments" ADD COLUMN IF NOT EXISTS "speaker_stays" BOOLEAN`,
    );
    await queryRunner.query(
      `ALTER TABLE "assignments" ADD COLUMN IF NOT EXISTS "speaker_stays_for" VARCHAR(80)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "assignments" DROP COLUMN IF EXISTS "speaker_stays_for"`,
    );
    await queryRunner.query(
      `ALTER TABLE "assignments" DROP COLUMN IF EXISTS "speaker_stays"`,
    );
  }
}

import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * «Вход не нужен» on a card with no sign-in (users screen, release 2, R-25):
 * why — one of three words, never free text — and until when. After that day
 * the card is counted among those without a sign-in again, marked «look
 * again». Every card that exists reads «not marked», which it is.
 */
export class LoginNotNeeded1962000000000 implements MigrationInterface {
  name = 'LoginNotNeeded1962000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "publishers" ADD COLUMN IF NOT EXISTS "login_not_needed_reason" VARCHAR(16) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "publishers" ADD COLUMN IF NOT EXISTS "login_not_needed_until" DATE NULL`,
    );
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "publishers" ADD CONSTRAINT "CHK_publishers_login_not_needed"
          CHECK (
            ("login_not_needed_reason" IS NULL AND "login_not_needed_until" IS NULL)
            OR ("login_not_needed_reason" IN ('no_device', 'child', 'declined')
                AND "login_not_needed_until" IS NOT NULL)
          );
      EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "publishers" DROP CONSTRAINT IF EXISTS "CHK_publishers_login_not_needed"`,
    );
    await queryRunner.query(
      `ALTER TABLE "publishers" DROP COLUMN IF EXISTS "login_not_needed_until"`,
    );
    await queryRunner.query(
      `ALTER TABLE "publishers" DROP COLUMN IF EXISTS "login_not_needed_reason"`,
    );
  }
}

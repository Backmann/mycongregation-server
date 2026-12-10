import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A new unbaptized publisher (R-41 of the publisher-status journal):
 *
 * - `unbaptized_since` — the day the card became an unbaptized publisher's.
 *   The body coordinator is offered an announcement for the first midweek
 *   meeting after it. A card made in the last three weeks as a NEW
 *   unbaptized publisher's (no «in our congregation since», ministry begun
 *   in the last two months) gets the day it was made.
 * - `member_since_checked_at` — the secretary looked at a card whose reports
 *   begin before «in our congregation since» and said it is right (a
 *   transfer whose earlier months stay with the old congregation). Cleared
 *   whenever «in our congregation since» changes.
 */
export class NewPublisherMarks1963000000000 implements MigrationInterface {
  name = 'NewPublisherMarks1963000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "publishers" ADD COLUMN IF NOT EXISTS "unbaptized_since" DATE NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "publishers" ADD COLUMN IF NOT EXISTS "member_since_checked_at" TIMESTAMPTZ NULL`,
    );
    await queryRunner.query(
      `UPDATE "publishers" SET "unbaptized_since" = ("created_at" AT TIME ZONE 'UTC')::date
        WHERE "appointment" = 'unbaptized_publisher'
          AND "unbaptized_since" IS NULL
          AND "deleted_at" IS NULL
          AND "member_since" IS NULL
          AND "ministry_start_date" >= date_trunc('month', now()) - interval '2 months'
          AND "created_at" >= now() - interval '21 days'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "publishers" DROP COLUMN IF EXISTS "member_since_checked_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "publishers" DROP COLUMN IF EXISTS "unbaptized_since"`,
    );
  }
}

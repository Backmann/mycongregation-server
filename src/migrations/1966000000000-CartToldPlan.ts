import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What the people of a published stand week were told (28 December 2026): the
 * plan as it was last said, and when it was last changed. Both empty at
 * first; the first change of a week already published fills the plan in.
 */
export class CartToldPlan1966000000000 implements MigrationInterface {
  name = 'CartToldPlan1966000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "cart_weeks" ADD COLUMN IF NOT EXISTS "told_plan" JSONB`,
    );
    await queryRunner.query(
      `ALTER TABLE "cart_weeks" ADD COLUMN IF NOT EXISTS "plan_changed_at" TIMESTAMPTZ`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "cart_weeks" DROP COLUMN IF EXISTS "plan_changed_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "cart_weeks" DROP COLUMN IF EXISTS "told_plan"`,
    );
  }
}

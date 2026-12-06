import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * When a sign-in was closed because its card left the congregation (users
 * audit, 6 December 2026). Closing is no longer optional on departure; a card
 * brought back within 30 days opens the sign-in it closed — and only that
 * one. Every account that exists reads «not closed that way», which it is.
 */
export class ClosedOnDeparture1961000000000 implements MigrationInterface {
  name = 'ClosedOnDeparture1961000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "closed_on_departure_at" TIMESTAMPTZ NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "closed_on_departure_at"`,
    );
  }
}

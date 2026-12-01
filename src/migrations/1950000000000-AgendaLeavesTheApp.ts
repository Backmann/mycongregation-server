import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The elders' agenda leaves the application (Lionel, 1 December 2026).
 *
 * The questions brought before the body of elders can be grave and
 * confidential; the coordinator and his assistant write them for themselves,
 * outside this application. What stays: the meeting as an appointment —
 * day, hour, place, prayers, the reminder — and the tasks. The minute-taker
 * goes with the record he kept. The area «Забота о возвещателях в особых
 * обстоятельствах» goes from the tasks by the same rule: a task in it says
 * no less than a question would.
 *
 * On the live database there were no meetings and no questions left (counted
 * 1 December 2026), and no task in the area «care». Down restores the shape,
 * not what was erased.
 */
export class AgendaLeavesTheApp1950000000000 implements MigrationInterface {
  name = 'AgendaLeavesTheApp1950000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "elders_meeting_items"`);
    await queryRunner.query(
      `ALTER TABLE "elders_meetings" DROP COLUMN IF EXISTS "minute_taker_publisher_id"`,
    );
    // Any task still in «care» is kept, as «other», not lost.
    await queryRunner.query(
      `UPDATE "elder_tasks" SET "area" = 'other' WHERE "area" = 'care'`,
    );
    await queryRunner.query(
      `ALTER TABLE "elder_tasks" DROP CONSTRAINT IF EXISTS "chk_elder_tasks_area"`,
    );
    await queryRunner.query(`
      ALTER TABLE "elder_tasks" ADD CONSTRAINT "chk_elder_tasks_area"
        CHECK ("area" IN (
          'ministry','teaching','organisation',
          'announcements','accounts','other'
        ))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "elder_tasks" DROP CONSTRAINT IF EXISTS "chk_elder_tasks_area"`,
    );
    await queryRunner.query(`
      ALTER TABLE "elder_tasks" ADD CONSTRAINT "chk_elder_tasks_area"
        CHECK ("area" IN (
          'ministry','teaching','care','organisation',
          'announcements','accounts','other'
        ))
    `);
    await queryRunner.query(`
      ALTER TABLE "elders_meetings"
        ADD COLUMN IF NOT EXISTS "minute_taker_publisher_id" uuid NULL
          REFERENCES "publishers"("id") ON DELETE SET NULL
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "elders_meeting_items" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "congregation_id" uuid NOT NULL
          REFERENCES "congregations"("id") ON DELETE CASCADE,
        "meeting_id" uuid NULL
          REFERENCES "elders_meetings"("id") ON DELETE CASCADE,
        "position" integer NOT NULL DEFAULT 0,
        "title" text NOT NULL,
        "source_text" text NULL,
        "source_url" text NULL,
        "presenter_publisher_id" uuid NULL
          REFERENCES "publishers"("id") ON DELETE SET NULL,
        "minutes" integer NOT NULL DEFAULT 10,
        "outcome" varchar(20) NULL,
        "outcome_note" text NULL,
        "task_id" uuid NULL REFERENCES "elder_tasks"("id") ON DELETE SET NULL,
        "created_by_id" uuid NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "area" varchar(20) NOT NULL DEFAULT 'other',
        "deleted_at" timestamptz NULL,
        CONSTRAINT "chk_meeting_items_outcome"
          CHECK ("outcome" IS NULL OR "outcome" IN ('reviewed','carried','task')),
        CONSTRAINT "chk_meeting_items_area"
          CHECK ("area" IN (
            'ministry','teaching','care','organisation',
            'announcements','accounts','other'
          ))
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_meeting_items_meeting"
        ON "elders_meeting_items" ("congregation_id", "meeting_id", "position")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_meeting_items_waiting"
        ON "elders_meeting_items" ("congregation_id")
        WHERE "meeting_id" IS NULL
    `);
  }
}

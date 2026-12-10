import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A special meeting of the congregation inside a branch representative's
 * visit (special-events R-12, 10 December 2026).
 *
 * The meeting is a row of `special_events` of its own, `special_meeting`,
 * hung on the visit by `parent_event_id`: its date, hour, place, note, theme
 * and publication are the columns every event already has, and its programme
 * lives in `memorial_items` by its id, as the Memorial's does. What it adds:
 *
 * - `parent_event_id` — the visit it belongs to;
 * - `replaces_kind` — 'midweek' / 'weekend' when it stands in for that
 *   meeting of the week; null — an extra meeting, the week as usual;
 * - `translate_to` — the language the talk is interpreted into, if any;
 * - `invited` — the congregations invited, as written;
 * - `cleaning_after` — the week's after-meeting group cleans after it.
 *
 * And `memorial_items.duration_minutes`: the length of a line, so the hours
 * of the programme follow from it (45 minutes for the talk).
 */
export class SpecialMeeting1964000000000 implements MigrationInterface {
  name = 'SpecialMeeting1964000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "special_events"
        ADD COLUMN IF NOT EXISTS "parent_event_id" UUID NULL,
        ADD COLUMN IF NOT EXISTS "replaces_kind" VARCHAR(10) NULL,
        ADD COLUMN IF NOT EXISTS "translate_to" VARCHAR(40) NULL,
        ADD COLUMN IF NOT EXISTS "invited_congregations" JSONB NULL,
        ADD COLUMN IF NOT EXISTS "cleaning_after" BOOLEAN NOT NULL DEFAULT TRUE
    `);
    await queryRunner.query(`
      ALTER TABLE "special_events"
        ADD CONSTRAINT "CHK_special_events_replaces_kind"
        CHECK ("replaces_kind" IS NULL OR "replaces_kind" IN ('midweek', 'weekend'))
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_special_events_parent"
        ON "special_events" ("parent_event_id")
        WHERE "parent_event_id" IS NOT NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "memorial_items"
        ADD COLUMN IF NOT EXISTS "duration_minutes" INTEGER NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The meetings themselves would be left as events of an unknown kind
    // with no visit: removed with their lines rather than left half-alive.
    await queryRunner.query(
      `DELETE FROM "memorial_items" WHERE "special_event_id" IN (SELECT "id" FROM "special_events" WHERE "type" = 'special_meeting')`,
    );
    await queryRunner.query(
      `DELETE FROM "special_events" WHERE "type" = 'special_meeting'`,
    );
    await queryRunner.query(
      `ALTER TABLE "memorial_items" DROP COLUMN IF EXISTS "duration_minutes"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_special_events_parent"`);
    await queryRunner.query(
      `ALTER TABLE "special_events" DROP CONSTRAINT IF EXISTS "CHK_special_events_replaces_kind"`,
    );
    await queryRunner.query(`
      ALTER TABLE "special_events"
        DROP COLUMN IF EXISTS "cleaning_after",
        DROP COLUMN IF EXISTS "invited_congregations",
        DROP COLUMN IF EXISTS "translate_to",
        DROP COLUMN IF EXISTS "replaces_kind",
        DROP COLUMN IF EXISTS "parent_event_id"
    `);
  }
}

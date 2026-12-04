import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tasks for any work and anyone (R-12, 3 December 2026).
 *
 * Two new tables and one column; nothing old is moved or rewritten.
 *
 * - `elder_task_recipients`: whom a task is for beyond the named brothers — a
 *   responsibility, a service group, the committee, the body. A task without
 *   rows here (all eleven that exist, and everything the app raises itself)
 *   reads as before from `assignee_kind` and `elder_task_assignees`.
 * - `elder_task_marks`: «Сделано» for one recipient — a group, an office, a
 *   brother — and who marked it.
 * - `elder_tasks.completion`: one is enough («any», what every task has meant
 *   until now — hence the default) or each marks his own («each»).
 *
 * The down migration drops the two tables and the column: marks made in the
 * meantime are lost, the tasks themselves are not; a task that was only for
 * offices or groups goes to the service committee rather than to nobody.
 */
export class TaskRecipientsAndMarks1956000000000 implements MigrationInterface {
  name = 'TaskRecipientsAndMarks1956000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "elder_tasks"
        ADD COLUMN IF NOT EXISTS "completion" varchar(4) NOT NULL DEFAULT 'any'
    `);
    await queryRunner.query(`
      ALTER TABLE "elder_tasks"
        ADD CONSTRAINT "CHK_elder_tasks_completion"
        CHECK ("completion" IN ('any', 'each'))
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "elder_task_recipients" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "task_id" uuid NOT NULL,
        "kind" varchar(20) NOT NULL,
        "responsibility_type" varchar(64),
        "service_group_id" uuid,
        "position" smallint NOT NULL DEFAULT 0,
        CONSTRAINT "PK_elder_task_recipients" PRIMARY KEY ("id"),
        CONSTRAINT "FK_elder_task_recipients_task" FOREIGN KEY ("task_id")
          REFERENCES "elder_tasks"("id") ON DELETE CASCADE,
        -- RESTRICT: groups are only ever soft-deleted; erasing one for good
        -- must not leave a task silently for nobody.
        CONSTRAINT "FK_elder_task_recipients_group" FOREIGN KEY ("service_group_id")
          REFERENCES "service_groups"("id") ON DELETE RESTRICT,
        -- Each kind carries exactly what it needs and nothing else.
        CONSTRAINT "CHK_elder_task_recipients_shape" CHECK (
          ("kind" = 'responsibility' AND "responsibility_type" IS NOT NULL AND "service_group_id" IS NULL)
          OR ("kind" = 'service_group' AND "service_group_id" IS NOT NULL AND "responsibility_type" IS NULL)
          OR ("kind" IN ('service_committee', 'body_of_elders')
              AND "responsibility_type" IS NULL AND "service_group_id" IS NULL)
        )
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_elder_task_recipients_task"
        ON "elder_task_recipients" ("task_id")
    `);
    // The same recipient twice on one task is one recipient.
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_elder_task_recipients_one"
        ON "elder_task_recipients" (
          "task_id", "kind",
          COALESCE("responsibility_type", ''),
          COALESCE("service_group_id", '00000000-0000-0000-0000-000000000000'::uuid)
        )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "elder_task_marks" (
        "task_id" uuid NOT NULL,
        "recipient_key" varchar(80) NOT NULL,
        "publisher_id" uuid,
        "by_user_id" uuid,
        "done_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_elder_task_marks" PRIMARY KEY ("task_id", "recipient_key"),
        CONSTRAINT "FK_elder_task_marks_task" FOREIGN KEY ("task_id")
          REFERENCES "elder_tasks"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_elder_task_marks_publisher" FOREIGN KEY ("publisher_id")
          REFERENCES "publishers"("id") ON DELETE SET NULL
      )
    `);
    // A card's links are found from the card's side (merge, delete).
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_elder_task_marks_publisher"
        ON "elder_task_marks" ("publisher_id")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // A task whose only recipients were rows would read as for nobody: it
    // goes to the service committee, which the old shape can say.
    await queryRunner.query(`
      UPDATE "elder_tasks" t SET "assignee_kind" = 'service_committee'
       WHERE t."assignee_kind" = 'people'
         AND EXISTS (SELECT 1 FROM "elder_task_recipients" r WHERE r."task_id" = t."id")
         AND NOT EXISTS (SELECT 1 FROM "elder_task_assignees" a WHERE a."task_id" = t."id")
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS "elder_task_marks"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "elder_task_recipients"`);
    await queryRunner.query(
      `ALTER TABLE "elder_tasks" DROP CONSTRAINT IF EXISTS "CHK_elder_tasks_completion"`,
    );
    await queryRunner.query(
      `ALTER TABLE "elder_tasks" DROP COLUMN IF EXISTS "completion"`,
    );
  }
}

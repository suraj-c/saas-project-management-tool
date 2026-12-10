-- Composite indexes tuned for dashboard/report queries (SC-007, SC-008).
-- Most are already declared in schema.prisma; these add partial/covering variants.

-- Completed tasks per project in a date range
CREATE INDEX IF NOT EXISTS "tasks_tenant_project_completed_idx"
  ON "tasks" ("tenant_id", "project_id", "completed_at")
  WHERE "deleted_at" IS NULL AND "completed_at" IS NOT NULL;

-- Overdue tasks: open tasks ordered by due date
CREATE INDEX IF NOT EXISTS "tasks_tenant_open_due_idx"
  ON "tasks" ("tenant_id", "due_date")
  WHERE "deleted_at" IS NULL AND "completed_at" IS NULL;

-- Hours logged per member / project in a date range
CREATE INDEX IF NOT EXISTS "time_entries_tenant_member_started_idx"
  ON "time_entries" ("tenant_id", "user_membership_id", "started_at")
  WHERE "stopped_at" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "time_entries_tenant_task_started_idx"
  ON "time_entries" ("tenant_id", "task_id", "started_at")
  WHERE "stopped_at" IS NOT NULL;

-- Unread notifications badge
CREATE INDEX IF NOT EXISTS "notifications_unread_idx"
  ON "notifications" ("tenant_id", "recipient_membership_id")
  WHERE "read_at" IS NULL;

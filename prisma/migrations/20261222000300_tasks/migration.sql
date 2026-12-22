CREATE TABLE "tasks" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "project_id" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "task_id" TEXT NOT NULL,
    "task_order" INTEGER NOT NULL,
    "goal" TEXT NOT NULL,
    "acceptance" JSONB NOT NULL,
    "dependencies" JSONB NOT NULL,
    "files" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'running', 'completed', 'failed')),
    "started_at" DATETIME,
    "completed_at" DATETIME,
    CONSTRAINT "tasks_project_id_job_id_fkey" FOREIGN KEY ("project_id", "job_id") REFERENCES "jobs" ("project_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "tasks_job_id_task_id_key" ON "tasks"("job_id", "task_id");
CREATE UNIQUE INDEX "tasks_job_id_task_order_key" ON "tasks"("job_id", "task_order");
CREATE UNIQUE INDEX "tasks_one_running_per_job" ON "tasks"("job_id") WHERE "status" = 'running';

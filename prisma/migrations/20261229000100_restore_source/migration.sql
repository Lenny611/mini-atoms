-- SQLite requires a table rebuild to add the project-scoped foreign key.
PRAGMA foreign_keys=OFF;
BEGIN IMMEDIATE;
CREATE TABLE "new_jobs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "project_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT,
    "base_version_id" TEXT,
    "restore_from_version_id" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "jobs_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "jobs_project_id_base_version_id_fkey" FOREIGN KEY ("project_id", "base_version_id") REFERENCES "versions" ("project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "jobs_project_id_restore_from_version_id_fkey" FOREIGN KEY ("project_id", "restore_from_version_id") REFERENCES "versions" ("project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
INSERT INTO "new_jobs" ("base_version_id", "created_at", "id", "progress", "project_id", "reason", "stage", "status", "updated_at") SELECT "base_version_id", "created_at", "id", "progress", "project_id", "reason", "stage", "status", "updated_at" FROM "jobs";
DROP TABLE "jobs";
ALTER TABLE "new_jobs" RENAME TO "jobs";
CREATE INDEX "jobs_status_created_at_idx" ON "jobs"("status", "created_at");
CREATE UNIQUE INDEX "jobs_project_id_id_key" ON "jobs"("project_id", "id");
COMMIT;
PRAGMA foreign_keys=ON;

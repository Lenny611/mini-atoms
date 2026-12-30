import type { PrismaClient } from "@prisma/client";
import { publishVersion } from "../../src/server/services/version.service";

// Transaction-only fixtures supply their own minimal app and dist.
// End-to-end publication tests pass a real buildAndVerify result instead.
export async function publishFixture(
  db: PrismaClient,
  jobId: string,
  root: string,
  delivery?: Parameters<typeof publishVersion>[4],
) {
  const { projectId, project, baseVersionId, restoreFromVersionId } =
    await db.job.findUniqueOrThrow({
      where: { id: jobId },
      select: {
        projectId: true,
        project: { select: { framework: true } },
        baseVersionId: true,
        restoreFromVersionId: true,
      },
    });
  return publishVersion(
    db,
    jobId,
    {
      projectId,
      framework: project.framework,
      baseVersionId,
      restoreFromVersionId,
      verified: { async check() {} },
    },
    root,
    delivery,
  );
}

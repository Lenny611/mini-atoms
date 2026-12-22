import type { NextRequest } from "next/server";
import { failure, projectRequest } from "@/server/lib/project-api";
import { rollbackVersion } from "@/server/services/version.service";
import { previewFailure } from "@/shared/schemas/projects";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/projects/[projectId]/versions/[versionId]/failure">,
) {
  const { projectId, versionId } = await context.params;
  if (
    request.headers.get("content-type")?.split(";")[0] !== "application/json" ||
    !previewFailure.safeParse(await request.json().catch(() => null)).success
  )
    return failure(400, "INVALID_INPUT", "无效的预览反馈。");
  return projectRequest(
    request,
    async (db, guestId) => ({
      rolledBack: await rollbackVersion(db, guestId, projectId, versionId),
    }),
    200,
  );
}

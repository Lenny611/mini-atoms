import type { NextRequest } from "next/server";
import { failure, projectRequest } from "@/server/lib/project-api";
import { acceptRestore } from "@/server/services/project.service";
import {
  projectAccepted,
  restoreVersionInput,
} from "@/shared/schemas/projects";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/projects/[projectId]/versions/[versionId]/restore">,
) {
  const { projectId, versionId } = await context.params;
  const json =
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ===
    "application/json";
  const body = restoreVersionInput.safeParse(
    json ? await request.json().catch(() => null) : null,
  );
  if (!body.success)
    return failure(400, "INVALID_INPUT", "无效的版本恢复请求。");
  return projectRequest(request, async (db, guestId) =>
    projectAccepted.parse(
      await acceptRestore(
        db,
        guestId,
        projectId,
        versionId,
        body.data.expectedPublishedVersionId,
      ),
    ),
  );
}

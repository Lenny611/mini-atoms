import type { NextRequest } from "next/server";
import { projectRequest } from "@/server/lib/project-api";
import { getProjectDetails } from "@/server/services/project.service";
import { projectDetails } from "@/shared/schemas/projects";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/projects/[projectId]">,
) {
  const { projectId } = await context.params;
  return projectRequest(request, async (db, guestId) => {
    const details = await getProjectDetails(db, guestId, projectId);
    return details && projectDetails.parse(details);
  });
}

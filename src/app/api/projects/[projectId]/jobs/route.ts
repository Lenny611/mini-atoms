import type { NextRequest } from "next/server";
import { submitPrompt } from "@/server/lib/project-api";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/projects/[projectId]/jobs">,
) {
  const { projectId } = await context.params;
  return submitPrompt(request, projectId);
}

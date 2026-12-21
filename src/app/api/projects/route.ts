import type { NextRequest } from "next/server";
import { projectRequest, submitPrompt } from "@/server/lib/project-api";
import { listProjects } from "@/server/services/project.service";
import { projectList } from "@/shared/schemas/projects";

export function GET(request: NextRequest) {
  return projectRequest(request, async (db, guestId) =>
    projectList.parse(await listProjects(db, guestId)),
  );
}

export function POST(request: NextRequest) {
  return submitPrompt(request);
}

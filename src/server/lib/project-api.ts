import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getDatabase } from "./prisma";
import { resolveGuest } from "../services/guest.service";
import { acceptPrompt, PromptError } from "../services/project.service";
import { createProjectInput, projectAccepted } from "@/shared/schemas/projects";

const headers = { "Cache-Control": "private, no-store" };

export function failure(status: number, code: string, message: string) {
  return NextResponse.json(
    { success: false, error: { code, message } },
    { status, headers },
  );
}

export async function projectRequest(
  request: NextRequest,
  run: (
    db: ReturnType<typeof getDatabase>,
    guestId: string,
  ) => Promise<unknown>,
  status = request.method === "POST" ? 202 : 200,
) {
  try {
    const db = getDatabase();
    const guestId = await resolveGuest(
      db,
      await cookies(),
      request.nextUrl.protocol === "https:",
    );
    const data = await run(db, guestId);
    if (data == null) return missingProject();
    return NextResponse.json({ success: true, data }, { status, headers });
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === "PROJECT_NOT_FOUND") return missingProject();
      if (error.code === "BUDGET_EXCEEDED")
        return failure(429, "BUDGET_EXCEEDED", "该应用的生成额度已用完。");
      if (error.code === "JOB_ACTIVE")
        return failure(409, "JOB_ACTIVE", "该应用已有任务正在执行。");
      if (error instanceof PromptError)
        return failure(
          error.code === "FRAMEWORK_CHANGE" || error.code === "VERSION_CONFLICT"
            ? 409
            : 400,
          error.code,
          error.message,
        );
    }
    return failure(500, "INTERNAL_ERROR", "项目请求失败，请稍后重试。");
  }
}

function missingProject() {
  return failure(404, "PROJECT_NOT_FOUND", "项目不存在或无权访问。");
}

export async function submitPrompt(request: NextRequest, projectId?: string) {
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  )
    return failure(400, "INVALID_INPUT", "请提交 JSON 格式的需求。");
  const body = createProjectInput.safeParse(
    await request.json().catch(() => null),
  );
  if (!body.success) return failure(400, "INVALID_INPUT", "请输入应用需求。");
  return projectRequest(request, async (db, guestId) =>
    projectAccepted.parse(
      await acceptPrompt(db, guestId, body.data.prompt, projectId),
    ),
  );
}

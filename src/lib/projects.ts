import type { QueryFunctionContext } from "@tanstack/react-query";
import { z } from "zod";
import {
  apiError,
  createProjectInput,
  projectAccepted,
  projectList,
  projectDetails,
  restoreVersionInput,
} from "@/shared/schemas/projects";

export class ProjectError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly detail?: string,
  ) {
    super(detail ?? "项目请求失败");
  }
}

async function request<T>(
  schema: z.ZodType<T>,
  options: RequestInit,
  path = "/api/projects",
) {
  const timeout = AbortSignal.timeout(15000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  const response = await fetch(path, { cache: "no-store", ...options, signal });
  if (!response.ok) {
    const parsed = apiError.safeParse(await response.json().catch(() => null));
    const error = parsed.data?.error;
    throw new ProjectError(
      response.status,
      error?.code,
      response.status < 500 ? error?.message : undefined,
    );
  }
  const result = z
    .object({ success: z.literal(true), data: schema })
    .parse(await response.json());
  return result.data;
}

export const projectsQuery = {
  queryKey: ["projects"],
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    request(projectList, { signal }),
  retry: false,
};

// Never queue a generation request for replay after reconnect.
export const promptMutationOptions = {
  networkMode: "always",
  retry: false,
} as const;

function sendPrompt(prompt: string, path: string, projectId?: string) {
  return request(
    projectAccepted.refine(
      (result) => !projectId || result.projectId === projectId,
    ),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(createProjectInput.parse({ prompt })),
    },
    path,
  );
}

export function createProject(prompt: string) {
  return sendPrompt(prompt, "/api/projects");
}

export function workspaceQuery(projectId: string) {
  return {
    queryKey: ["workspace", projectId],
    queryFn: async ({ client, signal }: QueryFunctionContext) => {
      // A direct workspace visit mounts both queries. Let the list establish
      // the guest cookie first, but don't block access if the list failed.
      if (!client.getQueryState(projectsQuery.queryKey)?.error) {
        await client.ensureQueryData(projectsQuery).catch(() => undefined);
      }
      return request(
        projectDetails.refine((project) => project.id === projectId),
        { signal },
        `/api/projects/${encodeURIComponent(projectId)}`,
      );
    },
    retry: false,
  };
}

export function submitChange(projectId: string, prompt: string) {
  return sendPrompt(
    prompt,
    `/api/projects/${encodeURIComponent(projectId)}/jobs`,
    projectId,
  );
}

export function restoreVersion(
  projectId: string,
  versionId: string,
  expectedPublishedVersionId: string,
) {
  return request(
    projectAccepted.refine((result) => result.projectId === projectId),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        restoreVersionInput.parse({ expectedPublishedVersionId }),
      ),
    },
    `/api/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/restore`,
  );
}

export async function reportPreviewFailure(
  projectId: string,
  versionId: string,
  reason: "error" | "timeout",
) {
  return request(
    z.object({ rolledBack: z.boolean() }),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    },
    `/api/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/failure`,
  );
}

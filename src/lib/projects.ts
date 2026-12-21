import { z } from "zod";
import {
  createProjectInput,
  projectAccepted,
  projectList,
  projectDetails,
} from "@/shared/schemas/projects";

async function request<T>(
  schema: z.ZodType<T>,
  options: RequestInit,
  path = "/api/projects",
) {
  const response = await fetch(path, options);
  if (!response.ok) throw new Error("项目请求失败");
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

function sendPrompt(prompt: string, path: string) {
  return request(
    projectAccepted,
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
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      request(
        projectDetails.refine((project) => project.id === projectId),
        { signal },
        `/api/projects/${encodeURIComponent(projectId)}`,
      ),
    retry: false,
  };
}

export function submitChange(projectId: string, prompt: string) {
  return sendPrompt(
    prompt,
    `/api/projects/${encodeURIComponent(projectId)}/jobs`,
  );
}

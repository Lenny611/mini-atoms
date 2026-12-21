import { z } from "zod";
import {
  createProjectInput,
  projectAccepted,
  projectList,
} from "@/shared/schemas/projects";

async function request<T>(schema: z.ZodType<T>, options: RequestInit) {
  const response = await fetch("/api/projects", options);
  const result = z
    .object({ success: z.literal(true), data: schema })
    .parse(await response.json());
  if (!response.ok) throw new Error("项目请求失败");
  return result.data;
}

export const projectsQuery = {
  queryKey: ["projects"],
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    request(projectList, { signal }),
  retry: false,
};

export function createProject(prompt: string) {
  return request(projectAccepted, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(createProjectInput.parse({ prompt })),
  });
}

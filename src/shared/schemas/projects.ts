import { z } from "zod";

export const createProjectInput = z.object({
  prompt: z.string().trim().min(1),
});

export const projectList = z.array(
  z.object({ id: z.string().min(1), name: z.string().min(1) }),
);

export const projectAccepted = z.object({
  projectId: z.string().min(1),
  jobId: z.string().min(1),
});

export const projectDetails = projectList.element.extend({
  messages: z.array(
    z.object({
      id: z.string().min(1),
      role: z.enum(["user", "assistant"]),
      content: z.string(),
      version: z.number().int().positive().optional(),
    }),
  ),
  publishedVersionId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]+$/)
    .nullish(),
  activeJob: z
    .object({
      id: z.string().min(1),
      progress: z.number().min(0).max(100),
      stage: z.string(),
    })
    .nullish(),
});

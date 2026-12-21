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

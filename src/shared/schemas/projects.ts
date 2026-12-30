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

const versionId = z.string().regex(/^[a-zA-Z0-9_-]+$/);

export const restoreVersionInput = z.strictObject({
  expectedPublishedVersionId: versionId,
});

export const projectDetails = projectList.element.extend({
  versions: z.array(
    z.object({
      id: versionId,
      number: z.number().int().positive(),
      createdAt: z.iso.datetime(),
      description: z.string().optional(),
      restoredFromNumber: z.number().int().positive().optional(),
    }),
  ),
  messages: z.array(
    z.object({
      id: z.string().min(1),
      role: z.enum(["user", "assistant"]),
      content: z.string(),
      version: z.number().int().positive().optional(),
    }),
  ),
  publishedVersionId: versionId.nullish(),
  lastJob: z
    .discriminatedUnion("status", [
      z.object({
        id: z.string().min(1),
        status: z.literal("succeeded"),
        versionId,
        versionNumber: z.number().int().positive(),
      }),
      z.object({
        id: z.string().min(1),
        status: z.literal("failed"),
        reason: z.string().min(1),
      }),
    ])
    .nullish(),
  activeJob: z
    .object({
      id: z.string().min(1),
      progress: z.number().min(0).max(100),
      stage: z.string(),
      restoreFromNumber: z.number().int().positive().optional(),
    })
    .nullish(),
});

export const apiError = z.object({
  success: z.literal(false),
  error: z.object({ code: z.string(), message: z.string().min(1) }),
});

export const previewFailure = z.strictObject({
  reason: z.enum(["error", "timeout"]),
});

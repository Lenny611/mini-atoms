import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { z } from "zod";

export const SANDBOX_LIMITS = {
  control: 64 * 1024,
  diagnostic: 4096,
  count: 128,
  file: 4 * 1024 * 1024,
  total: 16 * 1024 * 1024,
} as const;

export const reasons = z.enum([
  "configuration",
  "unavailable",
  "dependency",
  "browser",
  "timeout",
  "resource",
  "cleanup",
  "protocol",
  "unknown",
]);

export class SandboxError extends Error {
  constructor(
    readonly reason: z.infer<typeof reasons> | "stopped" = "protocol",
  ) {
    super(reason === "stopped" ? "任务已停止" : "构建执行环境不可用");
    this.name = "SandboxError";
  }
}

export async function readExact(path: string, size: number) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size !== size)
      throw new SandboxError();
    const data = Buffer.alloc(size);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(data, offset, size - offset);
      if (!bytesRead) throw new SandboxError();
      offset += bytesRead;
    }
    if ((await file.stat()).size !== size) throw new SandboxError();
    return data;
  } finally {
    await file.close();
  }
}

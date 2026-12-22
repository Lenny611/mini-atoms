import { lstat, mkdir, open, unlink, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join, resolve } from "node:path";

// Never create descendants through an existing link, even within a project.
async function ensureDirectory(path: string) {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!(await lstat(path)).isDirectory()) {
      throw new Error("项目目录不能是文件或符号链接");
    }
  }
}

export function projectFiles(
  dataRoot = resolve(process.env.MINI_ATOMS_DATA_ROOT || "data"),
) {
  async function directory(
    projectId: string,
    kind: "candidates" | "versions" | "metadata",
    id: string,
    create = true,
  ) {
    if (![projectId, id].every((part) => /^[a-zA-Z0-9_-]+$/.test(part))) {
      throw new Error("项目、任务或版本标识无效");
    }

    let path = dataRoot;
    for (const part of ["", "projects", projectId, kind, id]) {
      path = join(path, part);
      if (create) await ensureDirectory(path);
      else if (!(await lstat(path)).isDirectory())
        throw new Error("版本目录无效");
    }
    return path;
  }

  return {
    async createSpec(projectId: string, jobId: string, content: string) {
      const path = join(
        await directory(projectId, "metadata", jobId),
        "SPEC.md",
      );
      const handle = await open(path, "wx", 0o600);
      try {
        await handle.writeFile(content);
      } catch (error) {
        await unlink(path);
        throw error;
      } finally {
        await handle.close();
      }
      // Only the caller that exclusively created this file can roll it back.
      return () => unlink(path);
    },
    async readSpec(projectId: string, jobId: string) {
      const root = await directory(projectId, "metadata", jobId, false);
      const handle = await open(
        join(root, "SPEC.md"),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.nlink !== 1)
          throw new Error("无效的项目说明");
        return await handle.readFile("utf8");
      } finally {
        await handle.close();
      }
    },
    candidateDirectory: (projectId: string, jobId: string) =>
      directory(projectId, "candidates", jobId),
    existingVersionDirectory: (projectId: string, versionId: string) =>
      directory(projectId, "versions", versionId, false),
    versionDirectory: (projectId: string, versionId: string) =>
      directory(projectId, "versions", versionId),
    async createCandidateFile(
      projectId: string,
      jobId: string,
      relativePath: string,
      content: string,
    ) {
      const parts = relativePath.split("/");
      if (
        parts.some(
          (part) =>
            !part || part === "." || part === ".." || /[\\:\0]/.test(part),
        )
      ) {
        throw new Error("候选文件路径无效");
      }
      let path = await directory(projectId, "candidates", jobId);
      for (const part of parts.slice(0, -1)) {
        path = join(path, part);
        await ensureDirectory(path);
      }
      // Exclusive creation also rejects existing links at the destination.
      await writeFile(join(path, parts.at(-1)!), content, {
        flag: "wx",
        mode: 0o600,
      });
    },
  };
}

import { FRAMEWORKS, type FrameworkConfig } from "../lib/framework";
import { readExact, SANDBOX_LIMITS, SandboxError } from "../sandbox/files";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  checkPlanLimits,
  MAX_PLAN_FILES,
  MAX_PLAN_TASKS,
  ModelOutputError,
  taskPlanSchema,
  type ModelOutput,
} from "./protocol";

export class FilePlanError extends ModelOutputError {
  constructor(
    message: string,
    readonly diagnostic?: PlanDiagnostic,
  ) {
    super(message, "FILE_MISMATCH");
  }
}

export function isReadOnlyTemplate(path: string, framework: FrameworkConfig) {
  return framework.readOnly.some((name) => path === name);
}

const hidden = new Set([
  "package-lock.json",
  "index.html",
  "vite.config.ts",
  "tsconfig.json",
]);
const excluded = new Set(["node_modules", "dist", "coverage", "cache"]);
function directoryExtensions(
  path: string,
  framework: FrameworkConfig,
): readonly string[] | undefined {
  const directory = /^src\/([a-z]+)(?:\/[\p{L}\p{N}_-]+)*$/u.exec(path)?.[1];
  const allowed: Readonly<Record<string, readonly string[]>> =
    framework.writable;
  if (!directory || !Object.hasOwn(allowed, directory)) return;
  return allowed[directory];
}
const filename = /^[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.([a-z]+)$/u;

function writable(path: string, framework: FrameworkConfig) {
  if (path === framework.app || path === framework.styles) return true;
  const parts = path.split("/");
  const extension = filename.exec(parts.pop()!)?.[1];
  return (
    !!extension &&
    !!directoryExtensions(parts.join("/"), framework)?.includes(extension) &&
    !parts.some((part) => excluded.has(part.toLowerCase()))
  );
}

// Classify only from the template manifest and business path rules. Never stat a tool argument.
export function targetType(path: string, framework: FrameworkConfig) {
  if (path === "SPEC.md" || path === "plan.json") return "document";
  if (hidden.has(path) || isReadOnlyTemplate(path, framework))
    return "template";
  if (path === "." || path === "src" || directoryExtensions(path, framework))
    return "directory";
  if (writable(path, framework)) return "file";
  if (
    !path ||
    /[\\:\x00-\x1f]/.test(path) ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    return "invalid";
  return "unknown";
}

export function safeDiagnosticPath(path: string) {
  // The logging schema also validates diagnostics from completed projects.
  if (
    !Object.values(FRAMEWORKS).some((config) => {
      const type = targetType(path, config);
      return type !== "unknown" && type !== "invalid";
    })
  )
    return undefined;
  if (
    path.length > 180 ||
    /[^a-zA-Z0-9_./-]|secret|token|credential|passw|api[_-]?key|private|sk-|[a-z0-9]{32}/i.test(
      path,
    )
  )
    return undefined;
  return path;
}

const position = z.int32().positive().optional();
export const planDiagnosticSchema = z.object({
  rule: z.enum([
    "FILE_ENTRY_LIMIT",
    "PATH_OUT_OF_SCOPE",
    "DUPLICATE_PATH",
    "CREATE_EXISTING_FILE",
    "MODIFY_MISSING_FILE",
    "MISSING_ENTRY",
    "DUPLICATE_TASK_ID",
    "DEPENDENCY_UNAVAILABLE",
  ]),
  taskIndex: position,
  fileIndex: position,
  dependencyIndex: position,
  conflictTaskIndex: position,
  conflictFileIndex: position,
  path: z
    .string()
    .refine(
      (path) =>
        Object.values(FRAMEWORKS).some((config) => writable(path, config)) &&
        safeDiagnosticPath(path) === path,
    )
    .optional(),
});
export type PlanDiagnostic = z.infer<typeof planDiagnosticSchema>;

function diagnosticPath(path: string, framework: FrameworkConfig) {
  return writable(path, framework) && safeDiagnosticPath(path) ? { path } : {};
}

async function assertDirectory(path: string) {
  if (!(await lstat(path)).isDirectory()) throw new Error("无效的工程目录");
}

// Inspect the whole tree before copying or updating any files. Never descend
// into dependencies, build products or hidden directories.
async function inventory(root: string, framework: FrameworkConfig) {
  await assertDirectory(root);
  const files = new Map<string, number>();
  let count = 0;
  let total = 0;
  async function visit(parent: string) {
    for (const name of await readdir(join(root, parent))) {
      const path = parent ? parent + "/" + name : name;
      const stat = await lstat(join(root, path));
      if (stat.isSymbolicLink()) throw new Error("源码中不能包含符号链接");
      if (name.startsWith(".") || excluded.has(name.toLowerCase())) continue;
      if (
        stat.isDirectory() &&
        (path === "src" || directoryExtensions(path, framework))
      ) {
        await visit(path);
      } else if (
        stat.isFile() &&
        stat.nlink === 1 &&
        (hidden.has(path) ||
          isReadOnlyTemplate(path, framework) ||
          writable(path, framework))
      ) {
        // Bound snapshots before copying, indexing or allocating a build request.
        if (stat.size > SANDBOX_LIMITS.file) throw new SandboxError("resource");
        if (writable(path, framework)) {
          total += stat.size;
          if (++count > SANDBOX_LIMITS.count || total > SANDBOX_LIMITS.total)
            throw new SandboxError("resource");
        }
        files.set(path, stat.size);
      } else {
        throw new Error("工程包含不支持的文件或目录");
      }
    }
  }
  await visit("");
  return files;
}

export async function prepareCandidate(
  sourceDir: string,
  candidateDir: string,
  framework: FrameworkConfig = FRAMEWORKS.react,
) {
  await assertDirectory(candidateDir);
  if ((await readdir(candidateDir)).length) throw new Error("候选目录必须为空");
  const files = await inventory(sourceDir, framework);
  for (const required of [
    ...hidden,
    ...framework.readOnly,
    framework.app,
    framework.styles,
  ]) {
    if (!files.has(required)) throw new Error("工程缺少模板必需文件");
  }
  for (const path of files.keys()) {
    const target = join(candidateDir, path);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await copyFile(join(sourceDir, path), target, constants.COPYFILE_EXCL);
  }
}

// The fixed template uses numeric ranges. Never expose registry URLs or local paths.
const manifest = z.object({
  dependencies: z.record(
    z.string().regex(/^(@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/i),
    z.string().regex(/^[~^]?\d+(?:\.\d+){0,2}$/),
  ),
});

async function snapshotSources(
  candidateDir: string,
  includeTemplate: boolean,
  framework: FrameworkConfig,
  selected?: ReadonlySet<string>,
) {
  const sources: Record<string, string> = {};
  for (const [path, size] of await inventory(candidateDir, framework)) {
    if (writable(path, framework) && (!selected || selected.has(path))) {
      sources[path] = (
        await readExact(join(candidateDir, path), size)
      ).toString("utf8");
    } else if (includeTemplate && isReadOnlyTemplate(path, framework)) {
      // Filter before the snapshot is shared by listing, reading and searching.
      try {
        const text = (await readExact(join(candidateDir, path), size)).toString(
          "utf8",
        );
        if (path === "package.json") {
          const summary = manifest.safeParse(JSON.parse(text));
          if (summary.success)
            sources[path] = JSON.stringify(summary.data, null, 2);
        } else if (text.trim()) sources[path] = text;
      } catch (error) {
        if (
          !(error instanceof SyntaxError) &&
          (error as NodeJS.ErrnoException).code !== "ENOENT"
        )
          throw error;
      }
    }
  }
  return sources;
}

export async function readBuildSources(
  root: string,
  framework: FrameworkConfig,
) {
  const sources = new Map<string, Buffer>();
  for (const [path, size] of await inventory(root, framework))
    if (writable(path, framework))
      sources.set(path, await readExact(join(root, path), size));
  return sources;
}

export function readSources(
  candidateDir: string,
  selected?: ReadonlySet<string>,
  framework: FrameworkConfig = FRAMEWORKS.react,
) {
  return snapshotSources(candidateDir, false, framework, selected);
}

export function readToolSources(
  candidateDir: string,
  framework: FrameworkConfig = FRAMEWORKS.react,
) {
  return snapshotSources(candidateDir, true, framework);
}

export function validatePlan(
  plan: ModelOutput<"plan">,
  sources: Record<string, string>,
  framework: FrameworkConfig = FRAMEWORKS.react,
) {
  validateFiles(plan.files, sources, framework);
}

type LocatedFile = ModelOutput<"plan">["files"][number] & {
  taskIndex?: number;
  fileIndex?: number;
};

function validateFiles(
  files: LocatedFile[],
  sources: Record<string, string>,
  framework: FrameworkConfig,
) {
  if (!files.length) throw new FilePlanError("文件计划不能为空");
  // Avoid aliases on case-insensitive and Unicode-normalizing filesystems.
  const key = (path: string) => path.normalize("NFC").toLowerCase();
  const known = new Set(Object.keys(sources).map(key));
  const seen = new Map<string, number>();
  for (const [index, file] of files.entries()) {
    const { path, action, taskIndex, fileIndex = index + 1 } = file;
    const location = { taskIndex, fileIndex };
    if (!writable(path, framework))
      throw new FilePlanError("文件路径超出业务源码范围", {
        rule: "PATH_OUT_OF_SCOPE",
        ...location,
      });
    const id = key(path);
    const prior = seen.get(id);
    if (prior !== undefined)
      throw new FilePlanError("计划中存在重复路径", {
        rule: "DUPLICATE_PATH",
        ...location,
        ...diagnosticPath(path, framework),
        conflictTaskIndex: files[prior].taskIndex,
        conflictFileIndex: files[prior].fileIndex ?? prior + 1,
      });
    seen.set(id, index);
    if (
      action === "create"
        ? known.has(id)
        : action !== "modify" || !Object.hasOwn(sources, path)
    )
      throw new FilePlanError("仅能新增不存在的文件或修改已有文件", {
        rule:
          action === "create" ? "CREATE_EXISTING_FILE" : "MODIFY_MISSING_FILE",
        ...location,
        ...diagnosticPath(path, framework),
      });
  }
}

export async function writeChanges(
  candidateDir: string,
  plan: ModelOutput<"plan">,
  code: ModelOutput<"code">,
  framework: FrameworkConfig = FRAMEWORKS.react,
) {
  const sources = await readSources(candidateDir, undefined, framework);
  validatePlan(plan, sources, framework);
  const remaining = new Set(plan.files.map((file) => file.path));
  for (const { path, content } of code.files) {
    if (!remaining.delete(path))
      throw new FilePlanError("代码含计划外文件或重复路径");
    if (!content.trim()) throw new FilePlanError("文件内容不能为空");
  }
  if (remaining.size) throw new FilePlanError("代码缺少计划中的文件");

  for (const { path, content } of code.files)
    await writeSource(
      candidateDir,
      path,
      content,
      Object.hasOwn(sources, path),
    );
}

async function writeSource(
  root: string,
  path: string,
  content: string,
  exists: boolean,
) {
  const target = join(root, path);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const flags =
    constants.O_WRONLY |
    constants.O_NOFOLLOW |
    (exists ? constants.O_TRUNC : constants.O_CREAT | constants.O_EXCL);
  await writeFile(target, content, { flag: flags, mode: 0o600 });
}

// The checkpoint is the baseline plus verified deliveries, before this task.
// Check the entire diff before touching any file, including any partial creates.
export async function restoreTaskSources(
  candidate: string,
  expected: Record<string, string>,
  files: ModelOutput<"plan">["files"],
  framework: FrameworkConfig = FRAMEWORKS.react,
) {
  validatePlan({ summary: "恢复当前任务", files }, expected, framework);
  const actual = await readSources(candidate, undefined, framework);
  const allowed = new Set(files.map((file) => file.path));
  const paths = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  const changed = [...paths].filter((path) => actual[path] !== expected[path]);
  if (changed.some((path) => !allowed.has(path)))
    throw new FilePlanError(
      "生成结果与总计划不一致，当前任务范围外的源码已变化",
    );
  for (const path of changed) {
    if (Object.hasOwn(expected, path))
      await writeSource(
        candidate,
        path,
        expected[path],
        Object.hasOwn(actual, path),
      );
    else await unlink(join(candidate, path));
  }
  if (
    changed.length &&
    !isDeepStrictEqual(
      await readSources(candidate, undefined, framework),
      expected,
    )
  )
    throw new FilePlanError("候选源码恢复校验失败");
}

export function validateTaskPlan(
  plan: ModelOutput<"taskPlan">,
  sources: Record<string, string>,
  isModification: boolean,
  framework: FrameworkConfig = FRAMEWORKS.react,
): void {
  const parsed = taskPlanSchema.safeParse(plan);
  if (!parsed.success) {
    checkPlanLimits(parsed.error);
    throw new FilePlanError("任务计划不符合协议");
  }
  validateTaskSequence(plan.tasks, sources, isModification, framework);
}

export function validateTaskSequence(
  tasks: ModelOutput<"taskPlan">["tasks"],
  sources: Record<string, string>,
  isModification: boolean,
  framework: FrameworkConfig = FRAMEWORKS.react,
) {
  const files = tasks.flatMap((task, i) =>
    task.files.map((file, j) => ({
      ...file,
      taskIndex: i + 1,
      fileIndex: j + 1,
    })),
  );
  if (tasks.length > MAX_PLAN_TASKS)
    throw new FilePlanError("任务计划超出范围");
  // The schema counts distinct paths. Duplicate entries can still exceed this guard.
  const overflow = files[MAX_PLAN_FILES];
  if (overflow)
    throw new FilePlanError("任务计划超出范围", {
      rule: "FILE_ENTRY_LIMIT",
      taskIndex: overflow.taskIndex,
      fileIndex: overflow.fileIndex,
    });
  validateFiles(files, sources, framework);
  const targets = new Set(files.map(({ path }) => path));
  if (!isModification && !targets.has(framework.app))
    throw new FilePlanError(`首次创建必须修改 ${framework.app}`, {
      rule: "MISSING_ENTRY",
    });

  // An existing file scheduled for changes must be delivered before its consumers.
  const available = new Set(
    Object.keys(sources).filter(
      (path) => writable(path, framework) && !targets.has(path),
    ),
  );
  const ids = new Map<string, number>();
  for (const [index, task] of tasks.entries()) {
    const taskIndex = index + 1;
    const conflictTaskIndex = ids.get(task.id);
    if (conflictTaskIndex !== undefined)
      throw new FilePlanError("任务编号重复", {
        rule: "DUPLICATE_TASK_ID",
        taskIndex,
        conflictTaskIndex,
      });
    ids.set(task.id, taskIndex);
    for (const [i, path] of task.dependencies.entries()) {
      if (!available.has(path))
        throw new FilePlanError("依赖文件不存在或尚未交付", {
          rule: "DEPENDENCY_UNAVAILABLE",
          taskIndex,
          dependencyIndex: i + 1,
          ...diagnosticPath(path, framework),
        });
    }
    for (const file of task.files) available.add(file.path);
  }
}

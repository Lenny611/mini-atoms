import { FRAMEWORKS, type FrameworkConfig } from "../lib/framework";
import { z } from "zod";
import type { ToolDiagnostic } from "../services/usage.service";
import {
  isReadOnlyTemplate,
  readToolSources,
  safeDiagnosticPath,
  targetType,
} from "./files";

type Documents = Partial<Record<"SPEC.md" | "plan.json", string>>;
const path = z.string().min(1).max(4096);
const line = z.int().positive();
const cursor = z
  .string()
  .regex(/^[1-9]\d{0,14}$/)
  .optional();
const directory = { path: path.optional(), cursor };
const schemas = {
  list_files: z.strictObject(directory),
  read_file: z.strictObject({
    path,
    startLine: line.optional(),
    endLine: line.optional(),
    cursor,
  }),
  search_files: z.strictObject({
    ...directory,
    query: z.string().min(1).max(256).regex(/\S/),
  }),
};
const descriptions = {
  list_files:
    "列出项目相对目录一层的文件和目录，默认根目录。readOnly 标记只读文件。",
  read_file:
    "按相对路径读取源码或文档，startLine、endLine 从 1 开始，含首尾。package.json 只提供 dependencies 摘要。",
  search_files:
    "在相对目录下递归搜索字面关键词 query，区分大小写，默认从根目录搜索。仅搜索可读内容。",
};

export const readTools = Object.entries(schemas).map(([name, schema]) => {
  const parameters = z.toJSONSchema(schema);
  delete parameters.$schema;
  return {
    type: "function" as const,
    function: {
      name,
      description:
        descriptions[name as keyof typeof descriptions] +
        "续页时沿用参数并传入 cursor=nextCursor。",
      parameters,
    },
  };
});

function fail(error: string) {
  return { ok: false as const, error };
}

function page(next?: number) {
  return next === undefined
    ? { ok: true as const, truncated: false }
    : { ok: true as const, truncated: true, nextCursor: String(next) };
}

type Span = { line: number; start: number; end: number };

function readRange(
  source: string,
  args: z.infer<typeof schemas.read_file>,
  limit: number,
  spans: Span[],
) {
  // fitPage may retry with a smaller page. Track only the final page.
  spans.length = 0;
  const lines = source.split(/\r?\n/);
  const start = args.startLine ?? 1;
  const end = Math.min(args.endLine ?? lines.length, lines.length);
  if (start > end) return fail("INVALID_RANGE");
  // A character offset within the requested range also permits long single lines.
  let skip = Number(args.cursor ?? 0);
  let content = "";
  let count = 0;
  let offset = skip;
  for (let i = start; i <= end; i++) {
    let text = lines[i - 1] + (i < end ? "\n" : "");
    if (skip >= text.length && skip > 0) {
      skip -= text.length;
      continue;
    }
    const column = skip;
    text = text.slice(skip);
    skip = 0;
    const prefix = i + ": ";
    const room = limit - content.length - prefix.length;
    if (!count && room < 2) return fail("RESULT_TOO_LARGE");
    if (count === 300 || room < 2) break;
    let chunk = text.slice(0, room);
    if (/[\uD800-\uDBFF]$/.test(chunk)) chunk = chunk.slice(0, -1);
    // Line labels and separators are formatting, not source coverage.
    spans.push({
      line: i,
      start: column,
      end: column + chunk.length - Number(chunk.endsWith("\n")),
    });
    content += prefix + chunk;
    offset += chunk.length;
    count++;
    if (chunk.length < text.length) break;
    if (i === end) return { ...page(), content };
  }
  if (!count) return fail("INVALID_CURSOR");
  return { ...page(offset), content };
}

function metadata(path: string, framework: FrameworkConfig) {
  if (path === "package.json")
    return { readOnly: true, summary: "dependencies" };
  if (
    isReadOnlyTemplate(path, framework) ||
    targetType(path, framework) === "document"
  )
    return { readOnly: true };
  return {};
}

function browse(
  files: Map<string, string>,
  args: z.infer<typeof schemas.list_files>,
  limit: number,
  framework: FrameworkConfig,
  query?: string,
) {
  const dir = args.path ?? ".";
  if (
    dir.startsWith("/") ||
    dir.includes("\\") ||
    dir.split("/").includes("..")
  )
    return fail("NOT_FOUND");
  const prefix =
    dir === "." || dir === "./"
      ? ""
      : dir.replace(/^\.\//, "").replace(/\/$/, "") + "/";
  const paths = [...files.keys()].filter((p) => p.startsWith(prefix)).sort();
  if (prefix && !paths.length) return fail("NOT_FOUND");
  const offset = Number(args.cursor ?? 0);
  if (!query) {
    const entries = new Map<string, string>();
    for (const p of paths) {
      const [name, child] = p.slice(prefix.length).split("/");
      entries.set(prefix + name, child ? "directory" : "file");
    }
    if (offset && offset >= entries.size) return fail("INVALID_CURSOR");
    const items = [...entries]
      .slice(offset, offset + limit)
      .map(([path, type]) => ({ path, type, ...metadata(path, framework) }));
    return {
      ...page(entries.size > offset + limit ? offset + limit : undefined),
      entries: items,
    };
  }
  const matches = [];
  let found = 0;
  for (const path of paths) {
    for (const [index, text] of files.get(path)!.split(/\r?\n/).entries()) {
      const at = text.indexOf(query);
      if (at < 0 || found++ < offset) continue;
      if (matches.length === limit)
        return { ...page(offset + matches.length), matches };
      matches.push({
        path,
        ...metadata(path, framework),
        line: index + 1,
        snippet: text.slice(Math.max(0, at - 40), at + query.length + 60),
      });
    }
  }
  if (offset && !matches.length) return fail("INVALID_CURSOR");
  return { ...page(), matches };
}

// Re-page before serialization rather than slicing JSON or dropping the cursor.
function fitPage<T extends { ok: boolean }>(
  limit: number,
  maxChars: number,
  render: (limit: number) => T,
) {
  while (limit > 0 && maxChars >= 64) {
    const result = render(limit);
    const size = JSON.stringify(result).length;
    if (size <= maxChars) return result;
    limit = Math.floor(limit / 2);
  }
  return fail("RESULT_TOO_LARGE");
}

type Details = Pick<
  ToolDiagnostic,
  "targetType" | "path" | "failureReason" | "paginated" | "newInformation"
>;

function missingReason(
  { targetType: type, path }: Details,
  name: string,
  framework: FrameworkConfig,
) {
  if (type === "invalid") return "INVALID_PATH";
  if (type === "template")
    return path && isReadOnlyTemplate(path, framework)
      ? "UNKNOWN"
      : "TEMPLATE_HIDDEN";
  if (name !== "read_file") return "NO_VISIBLE_ENTRIES";
  if (type === "file" || type === "document") return "FILE_MISSING";
  return "UNKNOWN";
}

// One immutable view per task. Only the platform binds a directory and documents.
// Model-supplied paths never reach a filesystem API.
export function createReadTools(
  candidate: string,
  documents: Documents = {},
  pendingReads?: Set<string>,
  framework: FrameworkConfig = FRAMEWORKS.react,
) {
  async function snapshot() {
    const files = new Map(
      Object.entries(await readToolSources(candidate, framework)),
    );
    for (const name of ["SPEC.md", "plan.json"] as const) {
      const value = documents[name];
      if (typeof value === "string") files.set(name, value);
    }
    return files;
  }
  let current: ReturnType<typeof snapshot> | undefined;
  // Deduplicate returned items within this snapshot. This set never enters the log.
  const seen = new Set<string>();
  function observe(items: unknown[]) {
    const before = seen.size;
    for (const item of items) seen.add(JSON.stringify(item));
    return seen.size > before;
  }

  // A task can read overlapping slices using different line and cursor offsets.
  // Keep disjoint half-open intervals per line, without retaining the source.
  const coverage = new Map<string, Span[]>();
  function observeRead(path: string, spans: Span[]) {
    let progress = false;
    for (const span of spans) {
      const key = JSON.stringify([path, span.line]);
      const prior = coverage.get(key) ?? [];
      if (prior.some((old) => old.start <= span.start && old.end >= span.end))
        continue;
      const remaining = prior.filter((old) => {
        if (old.end < span.start || old.start > span.end) return true;
        span.start = Math.min(span.start, old.start);
        span.end = Math.max(span.end, old.end);
        return false;
      });
      coverage.set(key, [...remaining, span]);
      progress = true;
    }
    return progress;
  }

  async function execute(
    name: string,
    args: unknown,
    maxChars: number,
    details: Details,
  ) {
    if (!Object.hasOwn(schemas, name)) return fail("UNKNOWN_TOOL");
    const parsed = schemas[name as keyof typeof schemas].safeParse(args);
    if (!parsed.success) return fail("INVALID_ARGUMENTS");
    const input = parsed.data;
    const rawPath = input.path ?? ".";
    const relative =
      rawPath === "./" && name !== "read_file"
        ? "."
        : rawPath.replace(/^\.\//, "");
    const target =
      name === "read_file" ? relative : relative.replace(/\/$/, "");
    details.targetType = targetType(target, framework);
    details.path =
      details.targetType === "unknown" ? undefined : safeDiagnosticPath(target);
    details.paginated = !!input.cursor;
    try {
      const files = await (current ??= snapshot());
      if (name === "read_file") {
        const file = input as z.infer<typeof schemas.read_file>;
        const source = files.get(target);
        if (source === undefined) return fail("NOT_FOUND");
        const spans: Span[] = [];
        const result = fitPage(12000, maxChars, (n) => {
          const page = readRange(source, file, n, spans);
          return page.ok ? { ...page, ...metadata(target, framework) } : page;
        });
        if (result.ok) {
          details.newInformation = observeRead(target, spans);
          // A range can end without a cursor even if it omits part of the file.
          if (
            pendingReads?.has(target) &&
            source
              .split(/\r?\n/)
              .every((line, i) =>
                coverage
                  .get(JSON.stringify([target, i + 1]))
                  ?.some(
                    (span) => span.start === 0 && span.end === line.length,
                  ),
              )
          )
            pendingReads.delete(target);
        }
        return result;
      }
      const query =
        "query" in input && typeof input.query === "string"
          ? input.query
          : undefined;
      const result = fitPage(query ? 30 : 100, maxChars, (n) =>
        browse(files, input, n, framework, query),
      );
      if (result.ok)
        details.newInformation = observe(
          "entries" in result
            ? result.entries
            : result.matches.map(({ path, line }) => [path, line]),
        );
      return result;
    } catch {
      return fail("UNAVAILABLE");
    }
  }

  return async (
    name: string,
    args: unknown,
    maxChars = Infinity,
    details: Details = {},
  ) => {
    details.targetType = "unknown";
    details.paginated = false;
    details.newInformation = false;
    const result = await execute(name, args, maxChars, details);
    if (!result.ok) {
      details.failureReason =
        result.error === "NOT_FOUND"
          ? missingReason(details, name, framework)
          : result.error;
      return result;
    }
    details.failureReason = null;
    details.paginated ||= result.truncated;
    return result;
  };
}

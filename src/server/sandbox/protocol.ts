import { randomUUID } from "node:crypto";
import { z } from "zod";
import { targetType } from "../agent/files";
import { FRAMEWORKS, isFramework, type Framework } from "../lib/framework";

export const SANDBOX_LIMITS = {
  control: 64 * 1024,
  diagnostic: 4096,
  count: 128,
  file: 4 * 1024 * 1024,
  total: 16 * 1024 * 1024,
} as const;

const reasons = z.enum([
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

const identity = {
  jobId: z.uuid(),
  round: z.int32().nonnegative(),
  framework: z.custom<Framework>(
    (value) => typeof value === "string" && isFramework(value),
  ),
  operation: z.enum(["compile", "verify"]),
  executionId: z.uuidv4(),
};

const files = z
  .array(
    z.strictObject({
      path: z.string().min(1).max(512),
      bytes: z.int32().nonnegative().max(SANDBOX_LIMITS.file),
    }),
  )
  .max(SANDBOX_LIMITS.count);

function validFiles(entries: z.infer<typeof files>, framework?: Framework) {
  const config = framework && FRAMEWORKS[framework];
  const names = new Set<string>();
  let total = 0;
  for (const { path, bytes } of entries) {
    total += bytes;
    const key = path.normalize("NFC").toLowerCase();
    if (total > SANDBOX_LIMITS.total || names.has(key)) return false;
    names.add(key);
    if (config) {
      if (targetType(path, config) !== "file") return false;
    } else if (
      !bytes ||
      (path !== "index.html" && !/^assets\/[\w.-]+\.(js|css)$/.test(path))
    )
      return false;
  }
  return config
    ? [config.app, config.styles].every((name) =>
        entries.some((file) => file.path === name),
      )
    : names.has("index.html") &&
        entries.some((file) => file.path.endsWith(".js"));
}

export function assertDistFiles(entries: z.infer<typeof files>) {
  if (!validFiles(parse(files, entries))) throw new SandboxError();
}

const request = z
  .strictObject({ ...identity, files })
  .refine((value) =>
    validFiles(
      value.files,
      value.operation === "compile" ? value.framework : undefined,
    ),
  );
export type SandboxRequest = z.infer<typeof request>;

export function createRequest(input: Omit<SandboxRequest, "executionId">) {
  return parse(request, { ...input, executionId: randomUUID() });
}

const stage = z.enum(["typecheck", "build", "runtime"]);
export type SandboxStage = z.infer<typeof stage>;

export class ApplicationFailure extends Error {
  constructor(
    readonly stage: SandboxStage,
    diagnostic: string,
  ) {
    super(diagnostic);
  }
}

const event = z.discriminatedUnion("type", [
  z.strictObject({ ...identity, type: z.literal("progress"), stage }),
  z
    .strictObject({
      ...identity,
      type: z.literal("success"),
      exited: z.literal(true),
      complete: z.literal(true),
      cleaned: z.literal(true),
      files,
    })
    .refine((value) =>
      value.operation === "compile"
        ? validFiles(value.files)
        : !value.files.length,
    ),
  z.strictObject({
    ...identity,
    type: z.literal("application"),
    stage,
    diagnostic: z
      .string()
      .refine(
        (text) =>
          Buffer.byteLength(text) <= SANDBOX_LIMITS.diagnostic && !!text.trim(),
      ),
  }),
  z.strictObject({
    ...identity,
    type: z.literal("infrastructure"),
    reason: reasons,
  }),
  z.strictObject({ ...identity, type: z.literal("stopped") }),
]);
export type SandboxEvent = z.infer<typeof event>;

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new SandboxError();
  return result.data;
}

// One big-endian uint32 length, UTF-8 JSON, then raw bytes in manifest order.
// Never ask the transport to read a payload before its entire manifest passes.
export function encodeControl(message: SandboxRequest | SandboxEvent) {
  const value =
    "type" in message ? parse(event, message) : parse(request, message);
  const json = JSON.stringify(value);
  const size = Buffer.byteLength(json);
  if (size > SANDBOX_LIMITS.control) throw new SandboxError();
  const frame = Buffer.alloc(4 + size);
  frame.writeUInt32BE(size);
  frame.write(json, 4);
  return frame;
}

// Read exactly the requested byte count, returning short only at clean EOF.
export type SandboxReader = (bytes: number) => Promise<Buffer>;

async function readExact(read: SandboxReader, bytes: number) {
  const data = await read(bytes).catch(() => {
    throw new SandboxError();
  });
  if (data.length !== bytes) throw new SandboxError();
  return data;
}

async function readControl<T>(read: SandboxReader, schema: z.ZodType<T>) {
  const size = (await readExact(read, 4)).readUInt32BE();
  if (!size || size > SANDBOX_LIMITS.control) throw new SandboxError();
  const payload = await readExact(read, size);
  try {
    return parse(
      schema,
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload)),
    );
  } catch {
    throw new SandboxError();
  }
}

async function readFiles(
  read: SandboxReader,
  manifest: SandboxRequest["files"],
) {
  const contents = new Map<string, Buffer>();
  for (const { path, bytes } of manifest) {
    contents.set(path, bytes ? await readExact(read, bytes) : Buffer.alloc(0));
  }
  return contents;
}

export async function readRequest(read: SandboxReader) {
  const message = await readControl(read, request);
  return { message, contents: await readFiles(read, message.files) };
}

export async function readEvent(read: SandboxReader, expected: SandboxRequest) {
  const message = await readControl(read, event);
  for (const key of Object.keys(identity) as (keyof typeof identity)[]) {
    if (message[key] !== expected[key]) throw new SandboxError();
  }
  return message.type === "success"
    ? { ...message, contents: await readFiles(read, message.files) }
    : message;
}

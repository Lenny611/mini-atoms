import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  opendir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { assertDistFiles, SANDBOX_LIMITS, SandboxError } from "./protocol";

const manifest = z.record(
  z.string(),
  z.object({
    file: z.string(),
    isEntry: z.boolean().optional(),
    imports: z.array(z.string()).optional(),
    dynamicImports: z.array(z.string()).optional(),
    css: z.array(z.string()).optional(),
    assets: z.array(z.string()).optional(),
  }),
);

// The two fixed Vite templates use relative asset URLs. This checks direct
// references only. The browser still runs the output as untrusted content.
function entryScript(files: ReadonlyMap<string, Buffer>) {
  const html = files.get("index.html")!.toString("utf8");
  let script: string | undefined;
  for (const [, tag, attrs] of html.matchAll(/<(script|link)\b([^<>]*)>/gi)) {
    const scriptTag = tag.toLowerCase() === "script";
    const url = (
      scriptTag
        ? /\ssrc\s*=\s*(["'])([^"']+)\1/i
        : /\shref\s*=\s*(["'])([^"']+)\1/i
    ).exec(attrs)?.[2];
    if (!url) throw new SandboxError();
    const path = url.slice(2);
    if (!url.startsWith("./assets/") || !files.has(path))
      throw new SandboxError();
    if (scriptTag) {
      if (!path.endsWith(".js") || script) throw new SandboxError();
      script = path;
    }
  }
  if (!script) throw new SandboxError();
  return script;
}

// Vite's manifest records dynamic chunks that index.html does not mention.
// Never evaluate or parse bundled JavaScript in the trusted process.
function checkManifest(data: Buffer, files: ReadonlyMap<string, Buffer>) {
  const chunks = manifest.parse(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)),
  );
  const entry = chunks["index.html"];
  if (!entry?.isEntry || entry.file !== entryScript(files))
    throw new SandboxError();
  const expected = new Set(["index.html"]);
  const reachable = new Set(["index.html"]);
  for (const key of reachable) {
    const chunk = chunks[key];
    if (!Object.hasOwn(chunks, key) || !chunk.file.endsWith(".js"))
      throw new SandboxError();
    for (const dep of [
      ...(chunk.imports ?? []),
      ...(chunk.dynamicImports ?? []),
    ])
      reachable.add(dep);
    for (const asset of [
      chunk.file,
      ...(chunk.css ?? []),
      ...(chunk.assets ?? []),
    ]) {
      if (!files.has(asset)) throw new SandboxError();
      expected.add(asset);
    }
  }
  if (expected.size !== files.size) throw new SandboxError();
}

async function readExact(path: string, size: number) {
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

// Only after the compiler has stopped. Bound the directory walk and check the
// entire file inventory before allocating any payload buffers.
async function collect(root: string, fromVite: boolean) {
  try {
    const entries: { path: string; bytes: number }[] = [];
    const metadata = ".vite/manifest.json";
    let manifestSize = 0;
    async function visit(dir: string) {
      const folder = join(root, dir);
      if (!(await lstat(folder)).isDirectory()) throw new SandboxError();
      for await (const item of await opendir(folder)) {
        const path = dir ? dir + "/" + item.name : item.name;
        if (path === "assets" || (fromVite && path === ".vite")) {
          await visit(path);
          continue;
        }
        const info = await lstat(join(root, path));
        if (!info.isFile() || info.nlink !== 1) throw new SandboxError();
        if (fromVite && path === metadata) {
          if (info.size > SANDBOX_LIMITS.control) throw new SandboxError();
          manifestSize = info.size;
        } else {
          if (entries.length >= SANDBOX_LIMITS.count) throw new SandboxError();
          entries.push({ path, bytes: info.size });
        }
      }
    }
    await visit("");
    assertDistFiles(entries);
    if (fromVite && !manifestSize) throw new SandboxError();
    const files = new Map<string, Buffer>();
    for (const { path, bytes } of entries)
      files.set(path, await readExact(join(root, path), bytes));
    if (fromVite)
      checkManifest(await readExact(join(root, metadata), manifestSize), files);
    return files;
  } catch {
    throw new SandboxError();
  }
}

export function readDist(dist: string) {
  return collect(dist, true);
}

const digest = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");

export type SealedDist = {
  readonly directory: string;
  // Read fresh checked bytes for verification, or recheck an unpublished copy.
  read(directory?: string): Promise<Map<string, Buffer>>;
};

export async function withSealedDist<T>(
  files: ReadonlyMap<string, Buffer>,
  consume: (dist: SealedDist) => Promise<T>,
) {
  assertDistFiles(
    Array.from(files, ([path, data]) => ({ path, bytes: data.length })),
  );
  entryScript(files);
  const entries = Array.from(files);
  const hashes = new Map(entries.map(([path, data]) => [path, digest(data)]));
  const directory = await mkdtemp(join(tmpdir(), "mini-atoms-dist-"));
  try {
    await mkdir(join(directory, "assets"), { mode: 0o700 });
    for (const [path, data] of entries)
      await writeFile(join(directory, path), data, { mode: 0o400, flag: "wx" });
    return await consume({
      directory,
      async read(location = directory) {
        const snapshot = await collect(location, false);
        if (snapshot.size !== hashes.size) throw new SandboxError();
        for (const [path, data] of snapshot)
          if (hashes.get(path) !== digest(data)) throw new SandboxError();
        return snapshot;
      },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

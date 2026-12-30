// This entry runs inside bwrap. It sees only the selected template's modules.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  checkSource,
  compilerArgs,
  VerificationError,
} from "../agent/source-policy";
import { requireFramework, type Framework } from "../lib/framework";

type Stage = "typecheck" | "build";
export class CompilerTimeout extends Error {}

function diagnostic(stage: Stage, paths: string[], output: string) {
  if (stage === "typecheck") {
    for (const line of output.split("\n")) {
      const match = /^(src\/[^()]+)(\(\d+,\d+\): error TS\d+): (.+)$/.exec(
        line,
      );
      if (match && paths.includes(match[1])) return line.slice(0, 400);
    }
  } else if (
    /Cannot apply unknown utility class|CssSyntaxError|Invalid declaration|Unclosed block|Unknown word/i.test(
      output,
    ) &&
    output.includes("src/styles.css")
  ) {
    return "src/styles.css 请检查样式语法及 @apply 使用的工具类。";
  }
}

export async function compileSources(
  framework: Framework,
  paths: string[],
  cwd: string,
  progress: (stage: Stage) => void | Promise<void>,
) {
  const config = requireFramework(framework);
  const compiler =
    framework === "vue3" ? await import("@vue/compiler-sfc") : undefined;
  const sources: Record<string, string> = {};
  for (const path of paths)
    sources[path] = new TextDecoder("utf8", { fatal: true }).decode(
      await readFile(join(cwd, path)),
    );
  for (const path of paths)
    checkSource(path, sources[path], sources, config, compiler);
  for (const stage of ["typecheck", "build"] as const) {
    await progress(stage);
    const checking = stage === "typecheck";
    const bin = join(
      cwd,
      "../node_modules/.bin",
      checking ? config.typecheck : "vite",
    );
    const args = compilerArgs(checking);
    if (!checking) args.push("--manifest");
    const deadline = AbortSignal.timeout(30_000);
    try {
      await promisify(execFile)(process.execPath, [bin, ...args], {
        cwd,
        signal: deadline,
        killSignal: "SIGKILL",
        maxBuffer: 128 * 1024,
        env: { NODE_ENV: "production", PATH: "/" },
      });
    } catch (error) {
      const failure = error as {
        code?: number | string;
        signal?: string;
        stdout: string;
        stderr: string;
      };
      if (deadline.aborted && failure.code === "ABORT_ERR")
        throw new CompilerTimeout();
      if (failure.signal) throw error;
      if (failure.code === 1 || (checking && failure.code === 2)) {
        const message = diagnostic(
          stage,
          paths,
          checking ? failure.stdout : failure.stderr,
        );
        if (message) throw new VerificationError(stage, message);
      }
      throw error;
    }
  }
}

if (require.main === module) {
  const [framework, ...paths] = process.argv.slice(2);
  compileSources(framework as Framework, paths, process.cwd(), (stage) => {
    process.stdout.write(stage + "\n");
  }).catch((error: unknown) => {
    if (error instanceof VerificationError) {
      process.stdout.write(
        JSON.stringify({ stage: error.stage, diagnostic: error.message }),
      );
      process.exitCode = 20;
    } else process.exitCode = error instanceof CompilerTimeout ? 21 : 1;
  });
}

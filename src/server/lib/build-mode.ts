import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { SandboxError } from "../sandbox/protocol";
import { resolveBuildMode } from "../sandbox/worker";

// Tests import the build pipeline without loading the Worker's keys or database.
function configuredMode() {
  if (process.env.MINI_ATOMS_BUILD_MODE !== undefined)
    return process.env.MINI_ATOMS_BUILD_MODE;
  try {
    return parseEnv(readFileSync(".env.local", "utf8")).MINI_ATOMS_BUILD_MODE;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return ""; // An unreadable configuration must fail closed.
  }
}

const configured = configuredMode();

export function buildMode() {
  const mode = resolveBuildMode({ MINI_ATOMS_BUILD_MODE: configured });
  if (mode === "sandbox" && process.platform !== "linux")
    throw new SandboxError("configuration");
  return mode;
}

export function reportBuildMode() {
  try {
    console.info("构建模式 " + buildMode());
  } catch {
    console.error(
      process.platform === "darwin"
        ? "构建模式不可用。可信 macOS 开发请在根目录 .env.local 设置 MINI_ATOMS_BUILD_MODE=local 并重启 Worker。"
        : "构建模式不可用。Linux Worker 需要 MINI_ATOMS_BUILD_MODE=sandbox。",
    );
  }
}

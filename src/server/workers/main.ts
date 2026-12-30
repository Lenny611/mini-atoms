import "../lib/local-env";
import { reportBuildMode } from "../lib/build-mode";
import { setTimeout as delay } from "node:timers/promises";
import { getDatabase } from "../lib/prisma";
import { runNextJob } from "./generation";

async function main() {
  const db = getDatabase();
  const mode = process.argv.includes("--prepare-only")
    ? "prepare-only"
    : "generate";
  if (mode === "generate") reportBuildMode();
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await db.$connect();
    console.info("后台任务服务已启动");
    while (!stopping) {
      if (!(await runNextJob(db, undefined, mode)) && !stopping)
        await delay(1000);
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch(() => {
  console.error("后台任务服务已停止，请检查数据库连接和迁移状态。");
  process.exitCode = 1;
});

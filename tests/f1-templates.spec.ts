import { expect, test, chromium } from "@playwright/test";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { FRAMEWORKS } from "../src/server/lib/framework";
import { PREVIEW_SANDBOX, previewPolicy } from "../src/shared/preview";

test.use({
  channel:
    process.env.PLAYWRIGHT_CHANNEL ||
    (existsSync(chromium.executablePath()) ? undefined : "chrome"),
  launchOptions: { chromiumSandbox: true },
});

const examples = {
  react: `import { useState } from "react";
    import { storage } from "./storage";
    export default function App() {
      const [count, setCount] = useState(Number(storage.getItem("count")));
      return <button onClick={() => {
        storage.setItem("count", String(count + 1));
        setCount(count + 1);
      }}>{count}</button>
    }`,
  vue3: `<script setup lang="ts">
    import { ref, onMounted } from "vue";
    import { storage } from "./storage";
    const count = ref(Number(storage.getItem("count")));
    function increment() { storage.setItem("count", String(++count.value)) }
    onMounted(() => {
      if (storage.getItem("fail")) {
        setTimeout(() => parent.postMessage({ type: "test:after-mount" }, "*"), 0);
        throw new Error("挂载失败");
      }
    });
    </script>
    <template><button @click="increment">{{ count }}</button></template>`,
};

for (const name of ["react", "vue3"] as const) {
  test(`F1.2 ${name} 模板在受限预览中初始化存储、交互并重载`, async ({
    page,
  }) => {
    test.setTimeout(60000);
    const config = FRAMEWORKS[name];
    const root = await mkdtemp(join(tmpdir(), "mini-atoms-template-"));
    try {
      const template = resolve(config.template);
      await cp(template, root, {
        recursive: true,
        filter: (path) =>
          path !== join(template, "node_modules") &&
          path !== join(template, "dist"),
      });
      await symlink(
        join(template, "node_modules"),
        join(root, "node_modules"),
        "dir",
      );
      await writeFile(join(root, config.app), examples[name]);
      const run = promisify(execFile);
      await run(
        join(root, "node_modules/.bin", config.typecheck),
        ["--noEmit"],
        { cwd: root },
      );
      await run(
        join(root, "node_modules/.bin/vite"),
        ["build", "--configLoader", "runner"],
        { cwd: root },
      );

      const origin = "https://template.invalid";
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (
          url.origin !== origin ||
          !/^\/(?:index\.html|assets\/[\w.-]+\.(js|css))$/.test(url.pathname)
        )
          return route.abort();
        await route.fulfill({
          path: join(root, "dist", url.pathname),
          headers: {
            "Access-Control-Allow-Origin": "null",
            "Content-Security-Policy": previewPolicy(origin + "/assets/"),
          },
        });
      });
      await page.setContent(
        `<iframe sandbox="${PREVIEW_SANDBOX}" data-count="7"></iframe>`,
      );
      await page.evaluate((src) => {
        const frame = document.querySelector("iframe")!;
        window.addEventListener("message", ({ source, data }) => {
          if (source !== frame.contentWindow) return;
          switch (data.type) {
            case "mini-atoms:storage:init":
              frame.contentWindow?.postMessage(
                {
                  type: "mini-atoms:storage:snapshot",
                  items: {
                    count: frame.dataset.count,
                    fail: frame.dataset.fail,
                  },
                },
                "*",
              );
              break;
            case "mini-atoms:storage:write":
              if (data.key === "count") frame.dataset.count = data.value;
              break;
            case "mini-atoms:ready":
            case "mini-atoms:error":
            case "test:after-mount":
              frame.dataset.events =
                (frame.dataset.events ?? "") + data.type + " ";
          }
        });
        frame.src = src;
      }, origin + "/index.html");
      const frame = page.locator("iframe");
      const button = frame.contentFrame().getByRole("button");
      await expect(frame).toHaveAttribute("data-events", "mini-atoms:ready ");
      await expect(button).toHaveText("7");
      await button.click();
      await expect(button).toHaveText("8");
      await expect(frame).toHaveAttribute("data-count", "8");

      const reload = (fail = false) =>
        frame.evaluate((element: HTMLIFrameElement, fail) => {
          element.dataset.events = "";
          if (fail) element.dataset.fail = "1";
          element.src = element.src;
        }, fail);
      await reload();
      await expect(frame).toHaveAttribute("data-events", "mini-atoms:ready ");
      await expect(button).toHaveText("8");
      if (name === "vue3") {
        await reload(true);
        await expect(frame).toHaveAttribute(
          "data-events",
          "mini-atoms:error test:after-mount ",
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

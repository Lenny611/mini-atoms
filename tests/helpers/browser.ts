import { expect } from "@playwright/test";
import { join } from "node:path";
import { previewFiles } from "../../src/server/sandbox/browser-entry";
import { localBrowserOptions } from "../../src/server/agent/build";
import { openPreview } from "../../src/server/sandbox/browser";

export async function assertScenario(
  files: ReadonlyMap<string, Buffer>,
  scenario: "react-form" | "vue-form" | "planet" | "ready" | "counter",
) {
  const session = await openPreview(files, localBrowserOptions());
  const { frame } = session;
  try {
    const button = frame.getByRole("button");
    const output = frame.locator("output");
    switch (scenario) {
      case "planet":
        await expect(button).toHaveText("地球");
        await button.click();
        await expect(button).toHaveText("火星");
        break;
      case "ready":
        await expect(frame.locator("main")).toHaveText("准备就绪");
        break;
      case "counter":
        await expect(output).toHaveText("0");
        await frame.getByRole("button", { name: "增加" }).click();
        await expect(output).toHaveText("3");
        break;
      case "react-form":
      case "vue-form":
        await expect(output).toHaveText("0");
        await (
          scenario === "react-form"
            ? frame.locator("input")
            : frame.getByRole("spinbutton")
        ).fill("12");
        await button.click();
        await expect(output).toHaveText("12");
    }
    await session.assertReady();
  } finally {
    await session.close();
  }
}

export async function assertBuiltScenario(
  candidate: string,
  scenario: Parameters<typeof assertScenario>[1],
) {
  await assertScenario(await previewFiles(join(candidate, "dist")), scenario);
}

import { chromium, errors, type Browser } from "playwright";
import { PREVIEW_SANDBOX, previewPolicy } from "../../shared/preview";

const origin = "https://candidate.invalid";
const entry = origin + "/preview/index.html";
type BrowserOptions = {
  executablePath?: string;
  channel?: string;
  timeout?: number;
};

export class BrowserFailure extends Error {
  constructor(readonly reason: "application" | "browser" | "timeout") {
    super(
      reason === "application"
        ? "应用资源加载、组件挂载或交互检查失败，请检查启动异常和事件处理。"
        : "浏览器验证环境不可用",
    );
    this.name = "BrowserFailure";
  }
}

async function close(browser: Browser) {
  try {
    await browser.close();
  } catch {
    throw new BrowserFailure("browser");
  }
}

// Both production verification and the fixed test scenarios use this exact
// frame. No callback, page script or launch arguments come from the request.
export async function openPreview(
  files: ReadonlyMap<string, Buffer>,
  options: BrowserOptions,
) {
  const timeout = options.timeout ?? 10_000;
  let browser: Browser | undefined;
  let failed = false;
  let crashed = false;
  try {
    const env: Record<string, string> = {};
    for (const key of [
      "PATH",
      "HOME",
      "FONTCONFIG_FILE",
      "FONTCONFIG_PATH",
      "TMPDIR",
    ]) {
      const value = process.env[key];
      if (value) env[key] = value;
    }
    browser = await chromium.launch({
      chromiumSandbox: true,
      executablePath: options.executablePath,
      channel: options.channel,
      env,
      timeout: 10_000,
    });
    const session = browser;
    const page = await session.newPage({ serviceWorkers: "block" });
    page.setDefaultTimeout(timeout);
    page.on("crash", () => {
      crashed = true;
    });
    page.on("pageerror", () => {
      failed = true;
    });
    await page.context().route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const prefix = "/preview/";
      const body =
        url.origin === origin &&
        url.pathname.startsWith(prefix) &&
        files.get(url.pathname.slice(prefix.length));
      if (!body) {
        failed = true;
        await route.abort();
        return;
      }
      await route.fulfill({
        body,
        contentType: url.pathname.endsWith(".js")
          ? "text/javascript"
          : url.pathname.endsWith(".css")
            ? "text/css"
            : "text/html; charset=utf-8",
        headers: {
          "Access-Control-Allow-Origin": "null",
          "Content-Security-Policy": previewPolicy(origin + "/preview/assets/"),
        },
      });
    });
    await page.setContent(
      `<iframe sandbox="${PREVIEW_SANDBOX}" width="1024" height="768"></iframe>`,
    );
    await page.evaluate((src) => {
      const frame = document.querySelector("iframe")!;
      let initialized = false;
      window.addEventListener("message", (e) => {
        if (e.source !== frame.contentWindow || e.origin !== "null") return;
        switch (e.data?.type) {
          case "mini-atoms:storage:init":
            if (initialized) {
              frame.dataset.state = "error";
              return;
            }
            initialized = true;
            frame.contentWindow?.postMessage(
              { type: "mini-atoms:storage:snapshot", items: {} },
              "*",
            );
            break;
          case "mini-atoms:error":
            frame.dataset.state = "error";
            break;
          case "mini-atoms:ready":
            if (!frame.dataset.state)
              frame.dataset.state = initialized ? "ready" : "error";
        }
      });
      frame.src = src;
    }, entry);
    await page.locator("iframe[data-state]").waitFor();
    const frame = page.frame({ url: entry });
    if (!frame) throw new BrowserFailure("application");
    const assertReady = async () => {
      const state = await page.locator("iframe").getAttribute("data-state");
      if (crashed || !session.isConnected() || page.isClosed())
        throw new BrowserFailure("browser");
      if (
        failed ||
        state !== "ready" ||
        frame.isDetached() ||
        frame.url() !== entry
      )
        throw new BrowserFailure("application");
    };
    await assertReady();
    try {
      await frame
        .locator("#root :visible")
        .first()
        .waitFor({ timeout: Math.min(timeout, 3000) });
    } catch (error) {
      if (error instanceof errors.TimeoutError)
        throw new BrowserFailure("application");
      throw error;
    }
    await assertReady();
    return { frame, assertReady, close: () => close(session) };
  } catch (error) {
    const disconnected = crashed || (browser && !browser.isConnected());
    if (browser) await close(browser);
    if (disconnected) throw new BrowserFailure("browser");
    if (error instanceof BrowserFailure) throw error;
    if (failed) throw new BrowserFailure("application");
    throw new BrowserFailure(
      error instanceof errors.TimeoutError ? "timeout" : "browser",
    );
  }
}

export async function verifyBrowser(
  files: ReadonlyMap<string, Buffer>,
  options: BrowserOptions,
) {
  const session = await openPreview(files, options);
  await session.close();
}

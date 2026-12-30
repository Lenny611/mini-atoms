import { expect, test } from "@playwright/test";
import { localBrowserOptions } from "../src/server/agent/build";
import { verifyBrowser } from "../src/server/sandbox/browser";
import { assertScenario } from "./helpers/browser";

function fixture(content: string, action = "", handshake = true) {
  const start = `
    const send = type => parent.postMessage({type:'mini-atoms:'+type}, '*');
    const root = document.querySelector('#root');
    root.innerHTML = ${JSON.stringify(content)};
  `;
  const init = `
    addEventListener('message', event => {
      if (event.source !== parent || event.data.type !== 'mini-atoms:storage:snapshot') return;
      if (Object.keys(event.data.items).length) throw new Error();
      ${action}
    });
    send("storage:init");
  `;
  return new Map([
    [
      "index.html",
      Buffer.from(
        '<div id="root"></div><script type="module" src="./assets/main.js"></script>',
      ),
    ],
    ["assets/main.js", Buffer.from(start + (handshake ? init : action))],
  ]);
}

const ready = 'send("ready");';
const options = { ...localBrowserOptions(), timeout: 2000 };

test("F3.5 验证握手、空白挂载、页面错误、资源缺失和超时分类", async () => {
  test.setTimeout(60_000);
  const html = "<main>示例</main>";
  for (const files of [
    fixture(html, ready, false),
    fixture("", ready),
    fixture(html, 'throw new Error("private")'),
    fixture(html, 'send("error");'),
    fixture(html, 'import("./missing.js").catch(() => send("ready"));'),
  ]) {
    await expect(verifyBrowser(files, options)).rejects.toMatchObject({
      reason: "application",
    });
  }
  await expect(verifyBrowser(fixture(html), options)).rejects.toMatchObject({
    reason: "timeout",
  });
  await expect(
    verifyBrowser(fixture(html, ready), {
      executablePath: "/nonexistent/mini-atoms-browser",
    }),
  ).rejects.toMatchObject({ reason: "browser" });
});

test("F3.5 离线复用工具测试的固定交互，复查交互异常且不修改输入", async () => {
  await assertScenario(fixture("<main>准备就绪</main>", ready), "ready");
  const html = "<button>增加</button><output>0</output>";
  const script = (after: string) => `
    document.querySelector('button').onclick = () => {
      document.querySelector('output').textContent = '3';
      ${after}
    };
    ${ready}
  `;
  const files = fixture(html, script(""));
  const original = Array.from(files, ([path, data]) => [
    path,
    Buffer.from(data),
  ]);
  await assertScenario(files, "counter");
  expect(Array.from(files)).toEqual(original);
  await expect(
    assertScenario(fixture(html, script('send("error");')), "counter"),
  ).rejects.toMatchObject({ reason: "application" });
});

import { createApp, nextTick } from "vue";
import { initializeStorage } from "./storage";
import "./base.css";
import "./styles.css";

let failed = false;
function reportError() {
  if (failed) return;
  failed = true;
  window.parent.postMessage({ type: "mini-atoms:error" }, "*");
}

async function mount() {
  await initializeStorage();
  const { default: App } = await import("./App.vue");
  const root = document.getElementById("root");
  if (!root) throw new Error("缺少应用挂载节点");
  const app = createApp(App);
  // Vue can handle component errors without throwing out of mount().
  app.config.errorHandler = reportError;
  app.mount(root);
  await nextTick();
  if (!failed) window.parent.postMessage({ type: "mini-atoms:ready" }, "*");
}

mount().catch(reportError);

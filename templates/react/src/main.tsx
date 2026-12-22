import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { initializeStorage } from "./storage";
import "./base.css";
import "./styles.css";

function reportError() {
  window.parent.postMessage({ type: "mini-atoms:error" }, "*");
}

function Mounted() {
  useEffect(() => {
    window.parent.postMessage({ type: "mini-atoms:ready" }, "*");
  }, []);
  return null;
}

async function mount() {
  await initializeStorage();
  const { default: App } = await import("./App");
  const root = document.getElementById("root");
  if (!root) throw new Error("缺少应用挂载节点");
  createRoot(root, { onUncaughtError: reportError }).render(
    <>
      <App />
      <Mounted />
    </>,
  );
}

mount().catch(reportError);

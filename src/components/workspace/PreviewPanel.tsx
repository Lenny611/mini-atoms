"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { PREVIEW_SANDBOX } from "@/shared/preview";
import { previewStorage } from "./previewStorage";
import { Button } from "@/components/ui/button";
import { AppWindow, LoaderCircle } from "lucide-react";

type PreviewProps = {
  projectId: string;
  versionId?: string | null;
  loading: boolean;
  failed: boolean;
  onReady: (versionId: string) => void;
  active?: string;
  unavailable?: string;
  onFailure: (versionId?: string, reason?: "error" | "timeout") => void;
};

const READY_TIMEOUT_MS = 15000;

export function PreviewPanel({
  projectId,
  versionId,
  loading,
  failed,
  onReady,
  active,
  unavailable,
  onFailure,
}: PreviewProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const current = useRef<HTMLIFrameElement>(null);
  const [storageError, setStorageError] = useState(false);
  const pending =
    versionId && versionId !== active && versionId !== unavailable
      ? versionId
      : undefined;

  useLayoutEffect(() => {
    const target = frame.current?.contentWindow;
    const visible = current.current?.contentWindow;
    const storage = () =>
      previewStorage(projectId, () => setStorageError(true));
    const live = storage();
    const next = storage();
    let finished = false;
    let timeout: number;
    let retried = false;
    function fail(reason: "error" | "timeout") {
      if (finished || !pending) return;
      window.clearTimeout(timeout);
      if (!retried && navigator.onLine && frame.current) {
        retried = true;
        frame.current.src = frame.current.src;
        timeout = window.setTimeout(() => fail("timeout"), READY_TIMEOUT_MS);
        return;
      }
      finished = true;
      onFailure(pending, reason);
    }
    function receive(event: MessageEvent) {
      if (event.origin !== "null") return;
      if (visible && event.source === visible) {
        live.receive(visible, event.data, false);
        return;
      }
      if (!target || event.source !== target || !pending || finished) return;
      if (event.data?.type === "mini-atoms:ready") {
        if (!next.commit() && frame.current) {
          frame.current.src = frame.current.src;
          return;
        }
        finished = true;
        onReady(pending);
      } else if (event.data?.type === "mini-atoms:error") fail("error");
      else next.receive(target, event.data, true);
    }
    window.addEventListener("message", receive);
    if (pending)
      timeout = window.setTimeout(() => fail("timeout"), READY_TIMEOUT_MS);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("message", receive);
    };
  }, [projectId, active, pending, onReady, onFailure]);
  const showRetry = !!versionId && versionId === unavailable;
  const frames = [active, pending].filter((id): id is string => !!id);
  const Icon = loading || pending ? LoaderCircle : AppWindow;
  return (
    <section
      aria-label="应用预览"
      className="relative min-h-0 min-w-0 overflow-hidden rounded-2xl border border-line bg-background"
    >
      {/* Keep the mounted iframe and its state when a pending version becomes active. */}
      {frames.map((id) => (
        <iframe
          key={id}
          ref={id === pending ? frame : current}
          title={id === active ? "应用预览" : "正在准备应用预览"}
          sandbox={PREVIEW_SANDBOX}
          referrerPolicy="no-referrer"
          className={
            id === active
              ? "block size-full border-0"
              : "invisible absolute inset-0 size-full border-0"
          }
          src={`/preview/${encodeURIComponent(projectId)}/${encodeURIComponent(id)}/index.html`}
        />
      ))}
      {storageError && (
        <div role="alert" className="absolute bottom-2 left-2 bg-white p-2">
          浏览器本地存储不可用，数据可能无法保存。
        </div>
      )}
      {showRetry && (
        <div
          role="alert"
          className="absolute inset-x-0 top-3 mx-auto flex w-fit items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-1 text-sm shadow-sm"
        >
          {active ? "新版本未能加载，已保留原版本" : "预览暂时无法加载"}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onFailure(undefined)}
          >
            重试预览
          </Button>
        </div>
      )}
      {!active && (
        <div
          role="status"
          className="grid h-full place-content-center justify-items-center gap-3 bg-[radial-gradient(#e7e9f0_0.8px,transparent_0.8px)] bg-size-[20px_20px] text-center"
        >
          <div className="mb-2 grid size-16 place-items-center rounded-2xl border border-indigo-100 bg-indigo-50 text-primary">
            <Icon
              aria-hidden
              className={loading ? "size-7 animate-spin" : "size-8"}
              strokeWidth={1.6}
            />
          </div>
          <h2 className="text-lg font-semibold">应用预览</h2>
          <p className="px-4 text-sm text-muted-foreground">
            {pending
              ? "正在准备预览…"
              : showRetry
                ? "请重试加载预览"
                : loading
                  ? "正在读取项目…"
                  : failed
                    ? "项目加载后即可查看预览"
                    : "应用生成后将在这里显示"}
          </p>
        </div>
      )}
    </section>
  );
}

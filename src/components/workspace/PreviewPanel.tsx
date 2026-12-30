"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { PREVIEW_SANDBOX } from "@/shared/preview";
import { previewStorage } from "./previewStorage";
import { Button } from "@/components/ui/button";
import {
  AppWindow,
  LoaderCircle,
  Monitor,
  RotateCw,
  Smartphone,
} from "lucide-react";

type PreviewProps = {
  projectId: string;
  versionId?: string | null;
  historical?: boolean;
  loading: boolean;
  failed: boolean;
  onReady: (versionId: string, historical: boolean) => void;
  active?: string;
  activeHistorical?: boolean;
  unavailable?: string;
  onFailure: (versionId?: string, reason?: "error" | "timeout") => void;
};

const READY_TIMEOUT_MS = 15000;

export function PreviewPanel({
  projectId,
  versionId,
  historical = false,
  loading,
  failed,
  onReady,
  active,
  activeHistorical = false,
  unavailable,
  onFailure,
}: PreviewProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const current = useRef<HTMLIFrameElement>(null);
  const [storageError, setStorageError] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [refresh, setRefresh] = useState<"idle" | "loading" | "failed">("idle");
  const [revision, setRevision] = useState(0);
  // A new publication supersedes an in-flight reload of the old version.
  const mounted = active === versionId && activeHistorical === historical;
  const canRefresh = !!active && mounted && versionId !== unavailable;
  if (!canRefresh && refresh !== "idle") setRefresh("idle");
  const refreshing = canRefresh && refresh === "loading";
  const pending =
    versionId && (!mounted || refreshing) && versionId !== unavailable
      ? versionId
      : undefined;

  useLayoutEffect(() => {
    const target = frame.current?.contentWindow;
    const visible = current.current?.contentWindow;
    // The mounted frame retains its own policy while the target is loading.
    const onStorageError = () => setStorageError(true);
    const live = previewStorage(projectId, onStorageError, activeHistorical);
    const next = previewStorage(projectId, onStorageError, historical);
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
      // The current frame proves this version still works. Don't roll it back.
      if (refreshing) setRefresh("failed");
      else if (historical) onFailure(pending);
      else onFailure(pending, reason);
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
        if (refreshing) {
          setRevision((value) => value + 1);
          setRefresh("idle");
        } else onReady(pending, historical);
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
  }, [
    projectId,
    active,
    activeHistorical,
    pending,
    historical,
    refreshing,
    onReady,
    onFailure,
  ]);
  const showRetry = !historical && !!versionId && versionId === unavailable;
  const frames = [
    { id: active, visible: true, revision, trial: activeHistorical },
    {
      id: pending,
      visible: false,
      trial: historical,
      revision: refreshing ? revision + 1 : revision,
    },
  ];
  const Icon = loading || pending ? LoaderCircle : AppWindow;
  return (
    <section
      aria-label="应用预览"
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-background"
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1 sm:px-4 sm:py-2.5">
        <h2 className="mr-auto flex items-center gap-2 text-sm font-semibold sm:text-base">
          <AppWindow aria-hidden className="size-[18px] text-primary" />
          应用预览
        </h2>
        <div
          role="group"
          aria-label="预览尺寸"
          className="flex rounded-lg bg-rail p-0.5 text-muted-foreground"
        >
          {[
            { label: "桌面预览", phone: false, Device: Monitor },
            { label: "手机预览", phone: true, Device: Smartphone },
          ].map(({ label, phone, Device }) => (
            <Button
              key={label}
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              title={label}
              aria-pressed={mobile === phone}
              onClick={() => setMobile(phone)}
              className="aria-pressed:bg-background aria-pressed:text-primary aria-pressed:shadow-sm"
            >
              <Device aria-hidden />
            </Button>
          ))}
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="刷新预览"
          title="刷新预览"
          disabled={!canRefresh || refreshing}
          onClick={() => setRefresh("loading")}
        >
          <RotateCw
            aria-hidden
            className={refreshing ? "motion-safe:animate-spin" : undefined}
          />
        </Button>
      </header>
      {refresh === "failed" && (
        <p role="alert" className="bg-rail px-4 py-2 text-sm text-destructive">
          刷新未成功，已保留当前预览。
        </p>
      )}
      {showRetry && (
        <div
          role="alert"
          className="flex items-center justify-center gap-2 bg-rail px-3 py-1 text-sm"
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
      <div className="relative min-h-0 flex-1 bg-[radial-gradient(#e7e9f0_0.8px,transparent_0.8px)] bg-size-[20px_20px]">
        <div
          className={
            mobile
              ? "relative mx-auto h-full max-w-[390px] shadow-sm"
              : "relative h-full"
          }
        >
          {/* A reload needs two frames of the same version until the new one is ready. */}
          {frames.map(
            ({ id, visible, revision, trial }) =>
              id && (
                <iframe
                  key={`${id}:${trial}:${revision}`}
                  ref={visible ? current : frame}
                  title={visible ? "应用预览" : "正在准备应用预览"}
                  sandbox={PREVIEW_SANDBOX}
                  referrerPolicy="no-referrer"
                  className={
                    visible
                      ? "block size-full border-0 bg-background"
                      : "invisible absolute inset-0 size-full border-0"
                  }
                  src={`/preview/${encodeURIComponent(projectId)}/${encodeURIComponent(id)}/index.html`}
                />
              ),
          )}
        </div>
        {storageError && (
          <div role="alert" className="absolute bottom-2 left-2 bg-white p-2">
            浏览器本地存储不可用，数据可能无法保存。
          </div>
        )}
        {!active && (
          <div
            role="status"
            className="absolute inset-0 grid place-content-center justify-items-center gap-3 text-center"
          >
            <div className="mb-2 grid size-16 place-items-center rounded-2xl border border-indigo-100 bg-indigo-50 text-primary">
              <Icon
                aria-hidden
                className={loading ? "size-7 animate-spin" : "size-8"}
                strokeWidth={1.6}
              />
            </div>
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
      </div>
    </section>
  );
}

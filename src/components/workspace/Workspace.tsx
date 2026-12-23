"use client";

import { useCallback, useState } from "react";
import { reportPreviewFailure } from "@/lib/projects";
import { visibleProgress } from "@/lib/generation";
import { ChatPanel } from "./ChatPanel";
import { PreviewPanel } from "./PreviewPanel";
import { useWorkspace } from "./useWorkspace";

export function Workspace({ projectId }: { projectId: string }) {
  const {
    app,
    job,
    notice,
    interrupted,
    loading,
    failed,
    retry,
    disabled,
    submit,
  } = useWorkspace(projectId);
  const [ready, setReady] = useState<string>();
  const [unavailable, setUnavailable] = useState<string>();
  const onReady = useCallback((versionId: string) => {
    setReady(versionId);
    setUnavailable(undefined);
  }, []);
  const onFailure = useCallback(
    async (id?: string, reason?: "error" | "timeout") => {
      setUnavailable(id);
      if (!id || !reason || !navigator.onLine) return;
      try {
        if (reason === "timeout") {
          const response = await fetch(
            `/preview/${encodeURIComponent(projectId)}/${encodeURIComponent(id)}/index.html`,
            { cache: "no-store", signal: AbortSignal.timeout(5000) },
          );
          if (!response.ok && response.status !== 404) return;
        }
        await reportPreviewFailure(projectId, id, reason);
        retry();
      } catch {
        // Connectivity loss must leave the last mounted application usable.
      }
    },
    [projectId, retry],
  );
  const version = app?.publishedVersionId;
  // A missing published version unmounts the frame, including on access loss.
  if (!version && (ready || unavailable)) {
    setReady(undefined);
    setUnavailable(undefined);
  }
  const switching = !!version && version !== ready;
  // Keep the previous delivery visible until its replacement actually mounts.
  const messages = app?.messages ?? [];
  const pendingNumber =
    switching &&
    app?.lastJob?.status === "succeeded" &&
    app.lastJob.versionId === version
      ? app.lastJob.versionNumber
      : undefined;
  const completed =
    app?.lastJob?.status === "succeeded" &&
    app.lastJob.versionId === version &&
    !!version &&
    !switching;
  const progress = visibleProgress(job?.progress, completed);
  const statusText =
    job?.stage ??
    (switching && unavailable !== version
      ? "正在加载新版本…"
      : completed
        ? "生成完成"
        : undefined);

  return (
    <main className="grid min-h-0 flex-1 grid-cols-[clamp(300px,27vw,380px)_minmax(0,1fr)] overflow-hidden bg-rail max-sm:grid-cols-1 max-sm:grid-rows-2">
      <ChatPanel
        name={app?.name}
        messages={
          pendingNumber === undefined
            ? messages
            : messages.filter((message) => message.version !== pendingNumber)
        }
        loading={loading}
        loadFailed={failed}
        interrupted={interrupted}
        onRetry={retry}
        disabled={disabled || (switching && unavailable !== version)}
        notice={notice}
        onSubmit={submit}
        statusText={statusText}
        progress={progress}
      />
      <PreviewPanel
        projectId={projectId}
        versionId={version}
        loading={loading}
        failed={failed}
        active={ready}
        unavailable={unavailable}
        onReady={onReady}
        onFailure={onFailure}
      />
    </main>
  );
}

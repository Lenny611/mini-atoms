"use client";

import { useCallback, useState } from "react";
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
  const version = app?.publishedVersionId;
  // A missing published version unmounts the frame, including on access loss.
  if (!version && (ready || unavailable)) {
    setReady(undefined);
    setUnavailable(undefined);
  }
  const switching = !!version && version !== ready;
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
    <main className="grid h-dvh grid-cols-[clamp(320px,27vw,480px)_minmax(0,1fr)] overflow-hidden bg-[#f7f7f8] max-sm:grid-cols-1 max-sm:grid-rows-2">
      <ChatPanel
        name={app?.name}
        messages={app?.messages ?? []}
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
        onFailure={setUnavailable}
      />
    </main>
  );
}

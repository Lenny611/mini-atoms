"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { VersionHistory } from "./VersionHistory";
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
  const version = app?.publishedVersionId;
  const publishedNumber =
    app?.lastJob?.status === "succeeded" && app.lastJob.versionId === version
      ? app.lastJob.versionNumber
      : undefined;
  // Save the confirmed number with its frame, even while the next one loads.
  const [mounted, setMounted] = useState<{ id: string; number?: number }>();
  const ready = mounted?.id;
  const [unavailable, setUnavailable] = useState<string>();
  const onReady = useCallback(
    (versionId: string) => {
      setMounted({ id: versionId, number: publishedNumber });
      setUnavailable(undefined);
    },
    [publishedNumber],
  );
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
  // A missing published version unmounts the frame, including on access loss.
  if (!version && (ready || unavailable)) {
    setMounted(undefined);
    setUnavailable(undefined);
  }
  const switching = !!version && version !== ready;
  // Keep the previous delivery visible until its replacement actually mounts.
  const messages = app?.messages ?? [];
  const visibleMessages =
    switching && publishedNumber !== undefined
      ? messages.filter((message) => message.version !== publishedNumber)
      : messages;
  const completed = publishedNumber !== undefined && !switching;
  const progress = visibleProgress(job?.progress, completed);
  const statusText =
    job?.stage ??
    (switching && unavailable !== version
      ? "正在加载新版本…"
      : completed
        ? "生成完成"
        : undefined);

  return (
    <main className="flex min-h-0 flex-1 flex-col bg-rail px-2 pb-2 sm:px-3 sm:pb-3 min-[72rem]:max-[75rem]:px-1">
      <header className="flex shrink-0 items-center gap-1 py-1.5 sm:gap-2 sm:py-3">
        <Button asChild variant="ghost" size="icon">
          <Link href="/" aria-label="返回首页">
            <ArrowLeft aria-hidden className="size-5" />
          </Link>
        </Button>
        <h1
          className="mr-auto truncate text-lg font-semibold sm:text-xl"
          title={app?.name}
        >
          {app?.name || "工作台"}
        </h1>
        <VersionHistory messages={visibleMessages} current={mounted?.number} />
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(224px,1fr)_minmax(0,1fr)] gap-2 min-[59rem]:grid-cols-[clamp(300px,33%,380px)_minmax(0,1fr)] min-[59rem]:grid-rows-1 min-[75rem]:gap-3">
        <ChatPanel
          messages={visibleMessages}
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
      </div>
    </main>
  );
}

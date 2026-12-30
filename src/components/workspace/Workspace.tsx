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
    refetch,
    disabled,
    submit,
  } = useWorkspace(projectId);
  const version = app?.publishedVersionId;
  const publishedNumber =
    app?.lastJob?.status === "succeeded" && app.lastJob.versionId === version
      ? app.lastJob.versionNumber
      : undefined;
  // Preserve the last confirmed delivery while a trial occupies the preview.
  const [ready, setReady] = useState<string>();
  const [mountedTrial, setMountedTrial] = useState<string>();
  const [trial, setTrial] = useState<string>();
  const [trialError, setTrialError] = useState<string>();
  const [returning, setReturning] = useState(false);
  const [unavailable, setUnavailable] = useState<string>();
  const onReady = useCallback((versionId: string, historical: boolean) => {
    setTrialError(undefined);
    setMountedTrial(historical ? versionId : undefined);
    if (!historical) setReady(versionId);
    setUnavailable(undefined);
  }, []);
  const onFailure = useCallback(
    async (id?: string, reason?: "error" | "timeout") => {
      // Returning to a previously mounted release is a reload, not a new delivery.
      if (id && (!reason || (mountedTrial && id === ready))) {
        setTrial(mountedTrial);
        setTrialError(
          reason
            ? "返回当前版失败，已保留试用预览，请重试。"
            : "历史版本加载失败，已保留原预览。",
        );
        return;
      }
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
    [projectId, retry, mountedTrial, ready],
  );
  function tryVersion(id: string) {
    setTrialError(undefined);
    setUnavailable(undefined);
    setTrial(id);
  }
  async function returnToPublished() {
    setReturning(true);
    const latest = await refetch();
    setReturning(false);
    if (!latest.isSuccess) return;
    setTrialError(undefined);
    setUnavailable(undefined);
    setTrial(undefined);
  }
  // A missing published version unmounts the frame, including on access loss.
  if (
    !version &&
    (ready || unavailable || trial || mountedTrial || trialError)
  ) {
    setReady(undefined);
    setUnavailable(undefined);
    setTrial(undefined);
    setMountedTrial(undefined);
    setTrialError(undefined);
  }
  const active = mountedTrial ?? ready;
  const trialId = trial ?? mountedTrial;
  const goingBack = returning || (!trial && !unavailable);
  const trialVersion =
    trialId && app?.versions.find((item) => item.id === trialId);
  const switching = !!version && version !== ready;
  // Keep the previous delivery visible until its replacement actually mounts.
  const messages = app?.messages ?? [];
  const visibleMessages =
    switching && publishedNumber !== undefined
      ? messages.filter((message) => message.version !== publishedNumber)
      : messages;
  const completed = publishedNumber !== undefined && !switching && !trialId;
  const progress = visibleProgress(job?.progress, completed);
  const statusText =
    job?.stage ??
    (trialId
      ? "返回当前版后可继续修改应用"
      : switching && unavailable !== version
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
        <VersionHistory
          versions={app?.versions ?? []}
          publishedVersionId={version}
          mountedVersionId={active}
          onOpen={() => void refetch({ cancelRefetch: false })}
          onTry={returning || !version || !active ? undefined : tryVersion}
        />
      </header>
      {trialId && (
        <div className="mb-2 flex shrink-0 items-center gap-2 rounded-xl bg-accent px-3 py-2 text-sm text-accent-foreground">
          <p
            role="status"
            className="mr-auto flex flex-wrap items-center gap-x-3"
          >
            <strong className="font-semibold text-primary">
              {goingBack
                ? "正在返回当前版…"
                : trialId === mountedTrial
                  ? "正在试用"
                  : "正在加载"}
              {!goingBack && trialVersion && ` V${trialVersion.number}`}
            </strong>
            <span>试用更改不会保存</span>
          </p>
          <Button
            variant="outline"
            size="sm"
            className="rounded-lg border-line text-primary"
            disabled={goingBack}
            onClick={returnToPublished}
          >
            返回当前版
          </Button>
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(224px,1fr)_minmax(0,1fr)] gap-2 min-[59rem]:grid-cols-[clamp(300px,33%,380px)_minmax(0,1fr)] min-[59rem]:grid-rows-1 min-[75rem]:gap-3">
        <ChatPanel
          messages={visibleMessages}
          loading={loading}
          loadFailed={failed}
          interrupted={interrupted}
          onRetry={retry}
          disabled={
            disabled || !!trialId || (switching && unavailable !== version)
          }
          notice={trialError ?? notice}
          onSubmit={(prompt) => {
            setTrialError(undefined);
            return submit(prompt);
          }}
          statusText={statusText}
          progress={progress}
        />
        <PreviewPanel
          projectId={projectId}
          versionId={trial ?? version}
          historical={!!trial}
          activeHistorical={!!mountedTrial}
          loading={loading}
          failed={failed}
          active={active}
          unavailable={unavailable}
          onReady={onReady}
          onFailure={onFailure}
        />
      </div>
    </main>
  );
}

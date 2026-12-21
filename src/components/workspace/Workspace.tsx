"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { submitChange, workspaceQuery } from "@/lib/projects";
import { ChatPanel } from "./ChatPanel";
import { PreviewPanel } from "./PreviewPanel";

export function Workspace({ projectId }: { projectId: string }) {
  const project = useQuery(workspaceQuery(projectId));
  const change = useMutation({
    mutationFn: (prompt: string) => submitChange(projectId, prompt),
    onSuccess: async () => {
      await project.refetch();
    },
    retry: false,
  });
  const app = project.data;
  const job = app?.activeJob;
  const loading = !app && project.isFetching;
  const failed = !app && project.isError && !loading;

  return (
    <main className="grid h-dvh grid-cols-[clamp(320px,27vw,480px)_minmax(0,1fr)] overflow-hidden bg-[#f7f7f8] max-sm:grid-cols-1 max-sm:grid-rows-2">
      <ChatPanel
        name={app?.name}
        messages={app?.messages ?? []}
        loading={loading}
        loadFailed={failed}
        onRetry={() => void project.refetch()}
        disabled={!app || !!job || change.isPending}
        submitFailed={change.isError}
        onSubmit={async (prompt) => {
          await change.mutateAsync(prompt);
        }}
        statusText={job?.stage}
        progress={job?.progress}
      />
      <PreviewPanel
        projectId={projectId}
        versionId={app?.publishedVersionId}
        loading={loading}
        failed={failed}
      />
    </main>
  );
}

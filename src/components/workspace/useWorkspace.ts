import { useEffect, useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  promptMutationOptions,
  ProjectError,
  restoreVersion,
  submitChange,
  workspaceQuery,
} from "@/lib/projects";

import { accessLost, pollInterval } from "@/lib/generation";

// The same snapshot supplies progress, messages and the published version.
// Only the server can end a job. A lost response must not clear the old preview.
export function useWorkspace(projectId: string) {
  const client = useQueryClient();
  const options = workspaceQuery(projectId);
  const project = useQuery({
    ...options,
    retry: (attempt, error) =>
      attempt < 2 &&
      !!client.getQueryData(options.queryKey) &&
      !(error instanceof ProjectError && accessLost(error.status)),
    refetchInterval: ({ state }) => {
      return pollInterval(
        state.data?.activeJob?.id,
        state.error instanceof ProjectError ? state.error.status : undefined,
      );
    },
  });

  const change = useMutation({
    mutationKey: ["submitChange", projectId],
    mutationFn: (prompt: string) => submitChange(projectId, prompt),
    ...promptMutationOptions,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: options.queryKey });
    },
    onError: async (error) => {
      if (!navigator.onLine) return;
      // The request may have reached the worker even if its response was lost.
      if (
        !(error instanceof ProjectError) ||
        error.status === 409 ||
        error.status >= 500
      )
        await client.invalidateQueries({ queryKey: options.queryKey });
    },
  });

  const restore = useMutation({
    mutationKey: ["restoreVersion", projectId],
    mutationFn: (input: { sourceId: string; publishedId: string }) =>
      restoreVersion(projectId, input.sourceId, input.publishedId),
    onMutate: () => change.reset(),
    ...promptMutationOptions,
    // Refresh the baseline after conflicts and check for an accepted job
    // even if the POST response was lost. Never replay a restore request.
    onSettled: () => client.invalidateQueries({ queryKey: options.queryKey }),
  });

  const revoked =
    project.error instanceof ProjectError && accessLost(project.error.status);
  const app = revoked ? undefined : project.data;
  const interrupted = !!app && (project.isError || project.isPaused);
  const job = app?.activeJob;
  const { reset, isError } = change;
  useEffect(() => {
    // A refreshed active task supersedes a previous submission error.
    if (job && isError) reset();
  }, [job, isError, reset]);
  const notice =
    change.isError && !job
      ? (change.error instanceof ProjectError && change.error.detail) ||
        "未能发送修改需求，请重试。"
      : !job && app?.lastJob?.status === "failed"
        ? app.lastJob.reason
        : undefined;

  const { refetch } = project;
  const retry = useCallback(() => void refetch(), [refetch]);
  return {
    app,
    job,
    notice,
    interrupted,
    loading: !app && project.isFetching,
    failed:
      !app && !project.isFetching && (project.isError || project.isPaused),
    retry,
    refetch,
    disabled:
      !app || !!job || change.isPending || restore.isPending || interrupted,
    restoring: restore.isPending,
    restore: restore.mutateAsync,
    submit: async (prompt: string) => {
      await change.mutateAsync(prompt);
    },
  };
}

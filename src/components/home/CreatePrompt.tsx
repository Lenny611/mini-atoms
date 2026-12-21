"use client";

import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PromptInput } from "@/components/shared/PromptInput";
import {
  createProject,
  projectsQuery,
  ProjectError,
  promptMutationOptions,
} from "@/lib/projects";

export function CreatePrompt() {
  const router = useRouter();
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: async (prompt: string) => {
      // A first visit can still be receiving its guest cookie from the list.
      const list = client
        .getQueryCache()
        .find({ queryKey: projectsQuery.queryKey });
      if (list?.state.fetchStatus === "fetching") {
        await list.promise?.catch(() => undefined);
      }
      return createProject(prompt);
    },
    ...promptMutationOptions,
    onSuccess: ({ projectId }) => {
      void client.invalidateQueries({
        queryKey: projectsQuery.queryKey,
        refetchType: "none",
      });
      router.push(`/workspace/${encodeURIComponent(projectId)}`);
    },
  });
  return (
    <div className="relative w-full max-w-[780px]">
      <PromptInput
        placeholder="描述你想创建的应用…"
        disabled={create.isPending || create.isSuccess}
        onSubmit={async (prompt) => {
          await create.mutateAsync(prompt);
        }}
      />
      {create.isError && (
        <p
          role="alert"
          className="absolute top-full mt-3 px-2 text-sm text-destructive"
        >
          {(create.error instanceof ProjectError && create.error.detail) ||
            "未能创建应用，请稍后重试。"}
        </p>
      )}
    </div>
  );
}

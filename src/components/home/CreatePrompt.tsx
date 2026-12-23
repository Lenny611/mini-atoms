"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { PromptExamples } from "./PromptExamples";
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
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const replacement = useRef("");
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
      });
      router.push(`/workspace/${encodeURIComponent(projectId)}`);
    },
  });
  const disabled = create.isPending || create.isSuccess;

  function fill(prompt: string) {
    if (create.isError) create.reset();
    setDraft(prompt);
    inputRef.current?.focus();
  }

  return (
    <>
      <div className="mx-auto max-w-[724px]">
        <PromptInput
          placeholder="例如，做一个待办清单，支持添加任务、标记完成和查看剩余数量…"
          creation={{ value: draft, onChange: setDraft, inputRef }}
          className="rounded-[18px] border-[#dce2f5] shadow-[0_9px_38px_-21px_#4458bc56,0_1px_2px_#2532650a]"
          disabled={disabled}
          onSubmit={async (prompt) => {
            await create.mutateAsync(prompt);
          }}
        />
        {create.isError && (
          <p role="alert" className="mt-3 px-2 text-sm text-destructive">
            {(create.error instanceof ProjectError && create.error.detail) ||
              "未能创建应用，请稍后重试。"}
          </p>
        )}
      </div>
      <PromptExamples
        disabled={disabled}
        onChoose={(prompt) => {
          if (!draft.trim() || draft === prompt) return fill(prompt);
          replacement.current = prompt;
          dialog.current?.showModal();
        }}
      />
      <dialog
        ref={dialog}
        aria-labelledby="replace-title"
        aria-describedby="replace-detail"
        className="m-auto w-[min(400px,90vw)] rounded-2xl bg-background p-6 text-inherit shadow-2xl backdrop:bg-slate-950/35"
      >
        <h2 id="replace-title" className="text-lg font-semibold">
          替换当前需求？
        </h2>
        <p
          id="replace-detail"
          className="mt-2 text-sm leading-relaxed text-muted-foreground"
        >
          替换后，输入框里的草稿会被示例覆盖。你可以继续编辑，再开始创建。
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={() => dialog.current?.close()}
          >
            取消
          </Button>
          <Button
            type="button"
            onClick={() => {
              dialog.current?.close();
              fill(replacement.current);
            }}
          >
            确认替换
          </Button>
        </div>
      </dialog>
    </>
  );
}

"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { ArrowLeft, Atom, Check, RotateCw } from "lucide-react";
import type { z } from "zod";
import type { projectDetails } from "@/shared/schemas/projects";
import { PromptInput } from "@/components/shared/PromptInput";
import { Button } from "@/components/ui/button";

type ChatPanelProps = {
  name?: string;
  messages: z.infer<typeof projectDetails>["messages"];
  loading: boolean;
  loadFailed: boolean;
  interrupted: boolean;
  onRetry: () => void;
  onSubmit: (prompt: string) => Promise<void>;
  disabled: boolean;
  notice?: string;
  progress?: number;
  statusText?: string;
};

export function ChatPanel({
  name,
  messages,
  loading,
  loadFailed,
  interrupted,
  onRetry,
  onSubmit,
  disabled,
  notice,
  progress,
  statusText,
}: ChatPanelProps) {
  const history = useRef<HTMLDivElement>(null);
  const lastMessageId = messages.at(-1)?.id;
  useEffect(() => {
    const panel = history.current;
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [lastMessageId]);

  return (
    <section
      aria-label="应用对话"
      className="flex min-h-0 min-w-0 flex-col border-r border-zinc-200"
    >
      <header className="flex shrink-0 items-center gap-3 px-4 py-4">
        <Button asChild variant="ghost" size="icon">
          <Link href="/" aria-label="返回首页">
            <ArrowLeft className="size-6" />
          </Link>
        </Button>
        <h1 className="truncate text-xl font-semibold">{name || "工作台"}</h1>
      </header>
      <div
        ref={history}
        role="log"
        aria-label="对话记录"
        className="min-h-0 flex-1 space-y-7 overflow-y-auto overscroll-contain px-5 py-4 leading-relaxed wrap-anywhere"
      >
        {loading && (
          <p className="text-sm text-muted-foreground">正在加载项目…</p>
        )}
        {(loadFailed || interrupted) && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>{interrupted ? "项目状态同步中断" : "项目加载失败"}</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={onRetry}
              className="text-primary"
            >
              <RotateCw />
              重试
            </Button>
          </div>
        )}
        {messages.map(({ id, role, content, version }) =>
          role === "user" ? (
            <p
              key={id}
              className="ml-auto w-fit max-w-[90%] rounded-2xl bg-zinc-200/75 px-4 py-3 whitespace-pre-wrap"
            >
              <span className="sr-only">你：</span>
              {content}
            </p>
          ) : (
            <article key={id} className="flex items-start gap-3">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-white">
                <Atom className="size-6" strokeWidth={1.5} aria-hidden />
              </span>
              <div className="min-w-0">
                <h2 className="font-semibold leading-8">mini-atoms</h2>
                <p className="mt-1 whitespace-pre-wrap">{content}</p>
                {version !== undefined && (
                  <p className="mt-3 flex items-center gap-1 text-sm text-muted-foreground">
                    <Check aria-hidden className="size-4" />
                    版本 {version}
                  </p>
                )}
              </div>
            </article>
          ),
        )}
      </div>
      <footer className="shrink-0 space-y-3 p-4">
        {statusText && progress === undefined && (
          <p role="status" className="text-sm text-muted-foreground">
            {statusText}
          </p>
        )}
        {progress !== undefined && (
          <div role="status" className="text-sm">
            <div className="flex justify-between gap-2">
              <span>{statusText || "正在生成"}</span>
              <span>{progress}%</span>
            </div>
            <progress
              aria-label="生成进度"
              value={progress}
              max={100}
              className="h-1.5 w-full accent-primary"
            />
          </div>
        )}
        {notice && (
          <p role="alert" className="text-sm text-destructive">
            {notice}
          </p>
        )}
        <PromptInput
          placeholder="继续描述修改需求…"
          onSubmit={onSubmit}
          disabled={disabled}
          className="h-auto flex-row items-end gap-1 rounded-2xl p-2 [&_textarea]:max-h-36 [&_textarea]:min-h-11 [&_textarea]:py-2.5 [&_textarea]:text-base"
        />
      </footer>
    </section>
  );
}

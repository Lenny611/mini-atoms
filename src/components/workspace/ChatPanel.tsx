"use client";

import { useEffect, useRef } from "react";
import { Atom, Check, MessageSquare, RotateCw } from "lucide-react";
import type { z } from "zod";
import type { projectDetails } from "@/shared/schemas/projects";
import { PromptInput } from "@/components/shared/PromptInput";
import { Button } from "@/components/ui/button";

type ChatPanelProps = {
  messages: z.infer<typeof projectDetails>["messages"];
  loading: boolean;
  loadFailed: boolean;
  interrupted: boolean;
  onRetry: () => void;
  onSubmit: (prompt: string) => Promise<void>;
  disabled: boolean;
  notice?: string;
  progress?: number;
  progressLabel: string;
  statusText?: string;
};

export function ChatPanel({
  messages,
  loading,
  loadFailed,
  interrupted,
  onRetry,
  onSubmit,
  disabled,
  notice,
  progress,
  progressLabel,
  statusText,
}: ChatPanelProps) {
  const history = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const lastMessageId = messages.at(-1)?.id;
  useEffect(() => {
    const panel = history.current;
    if (panel && followLatest.current) panel.scrollTop = panel.scrollHeight;
  }, [lastMessageId]);

  return (
    <section
      aria-label="应用对话"
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-background"
    >
      <h2 className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2 text-sm font-semibold sm:py-4 sm:text-base">
        <MessageSquare aria-hidden className="size-[18px] text-primary" />
        应用对话
      </h2>
      <div
        ref={history}
        onScroll={({ currentTarget: panel }) => {
          followLatest.current =
            panel.scrollHeight - panel.scrollTop - panel.clientHeight <= 16;
        }}
        role="log"
        aria-label="对话记录"
        className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-3 text-sm leading-relaxed sm:p-4 wrap-anywhere"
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
              className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-tr-md bg-accent px-4 py-3 text-accent-foreground whitespace-pre-wrap"
            >
              <span className="sr-only">你：</span>
              {content}
            </p>
          ) : (
            <article key={id} className="flex items-start gap-2">
              <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-linear-to-br from-[#596aff] to-primary text-white">
                <Atom className="size-5" strokeWidth={1.5} aria-hidden />
              </span>
              <div className="min-w-0">
                <h3 className="font-semibold leading-8">mini-atoms</h3>
                <p className="mt-1 whitespace-pre-wrap">{content}</p>
                {version !== undefined && (
                  <p className="mt-3 flex w-fit items-center gap-1 rounded-full bg-rail px-2 py-1 text-xs text-muted-foreground">
                    <Check aria-hidden className="size-4" />
                    版本 {version}
                  </p>
                )}
              </div>
            </article>
          ),
        )}
      </div>
      <footer className="shrink-0 space-y-2 p-2 sm:space-y-3 sm:p-4">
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
              aria-label={progressLabel}
              value={progress}
              max={100}
              className="h-1.5 w-full accent-primary"
            />
          </div>
        )}
        {notice && (
          <p
            role="alert"
            className="max-h-[10dvh] overflow-auto text-sm text-destructive wrap-anywhere"
          >
            {notice}
          </p>
        )}
        <PromptInput
          placeholder="继续描述修改需求…"
          onSubmit={onSubmit}
          disabled={disabled}
          className="h-auto flex-row items-end gap-1 rounded-2xl p-2 [&_textarea]:max-h-[min(14dvh,9rem)] [&_textarea]:min-h-11 [&_textarea]:py-2.5 [&_textarea]:text-base"
        />
      </footer>
    </section>
  );
}

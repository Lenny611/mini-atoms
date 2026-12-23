import { useRef } from "react";
import { History, X } from "lucide-react";
import type { z } from "zod";
import type { projectDetails } from "@/shared/schemas/projects";
import { Button } from "@/components/ui/button";

export function VersionHistory({
  messages,
  current,
}: {
  messages: z.infer<typeof projectDetails>["messages"];
  current?: number;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const versions = new Map<number, string>();
  for (const message of messages) {
    if (message.role === "assistant" && message.version !== undefined)
      versions.set(message.version, message.content);
  }

  return (
    <>
      <Button
        variant="outline"
        aria-haspopup="dialog"
        className="rounded-xl border-line"
        onClick={() => dialog.current?.showModal()}
      >
        <History aria-hidden />
        版本记录
      </Button>
      <dialog
        aria-labelledby="version-title"
        ref={dialog}
        className="m-auto max-h-[85dvh] w-[min(480px,92vw)] flex-col rounded-2xl bg-background text-inherit shadow-2xl backdrop:bg-slate-950/35 open:flex"
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 id="version-title" className="text-lg font-semibold">
            版本记录
          </h2>
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭版本记录"
            onClick={() => dialog.current?.close()}
          >
            <X aria-hidden />
          </Button>
        </div>
        {versions.size === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            暂无版本
          </p>
        ) : (
          <ol className="divide-y divide-line overflow-y-auto overscroll-contain px-5">
            {Array.from(versions)
              .sort(([a], [b]) => b - a)
              .map(([version, content]) => (
                <li key={version} className="space-y-2 py-4">
                  <div className="flex items-center gap-2">
                    <strong className="font-semibold">版本 {version}</strong>
                    {version === current && (
                      <span className="rounded-full bg-accent px-2 py-1 text-xs font-semibold text-primary">
                        当前预览
                      </span>
                    )}
                  </div>
                  <p className="text-sm leading-relaxed whitespace-pre-wrap text-muted-foreground wrap-anywhere">
                    {content}
                  </p>
                </li>
              ))}
          </ol>
        )}
      </dialog>
    </>
  );
}

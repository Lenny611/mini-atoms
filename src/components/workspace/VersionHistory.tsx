import { useRef } from "react";
import { History, X } from "lucide-react";
import type { z } from "zod";
import type { projectDetails } from "@/shared/schemas/projects";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const versionTime = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function VersionHistory({
  versions,
  publishedVersionId,
  mountedVersionId,
  onOpen,
  onTry,
}: Pick<z.infer<typeof projectDetails>, "versions" | "publishedVersionId"> & {
  mountedVersionId?: string;
  onOpen: () => void;
  onTry?: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  return (
    <>
      <Button
        variant="outline"
        aria-haspopup="dialog"
        className="rounded-xl border-line"
        onClick={() => {
          dialog.current?.showModal();
          onOpen();
        }}
      >
        <History aria-hidden />
        版本记录
      </Button>
      <dialog
        aria-labelledby="version-title"
        ref={dialog}
        className="m-auto max-h-[85dvh] w-[min(530px,92vw)] flex-col rounded-2xl bg-background text-inherit shadow-2xl backdrop:bg-slate-950/25 open:flex"
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-3 sm:px-5">
          <History aria-hidden className="size-5 text-primary" />
          <h2 id="version-title" className="text-lg font-semibold">
            版本记录
          </h2>
          <span className="mr-auto text-sm text-muted-foreground">
            共 {versions.length} 个版本
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭版本记录"
            onClick={() => dialog.current?.close()}
          >
            <X aria-hidden />
          </Button>
        </div>
        {versions.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            暂无版本
          </p>
        ) : (
          <ol className="overflow-y-auto overscroll-contain">
            {versions.map((version) => {
              const viewing = version.id === mountedVersionId;
              const origin = version.restoredFromNumber
                ? `从 V${version.restoredFromNumber} 恢复`
                : undefined;
              return (
                <li
                  key={version.id}
                  className={cn(
                    "relative py-5 pr-4 pl-10 not-last:after:absolute not-last:after:top-8 not-last:after:left-5 not-last:after:h-full not-last:after:w-px not-last:after:bg-line sm:pr-6 sm:pl-12 sm:not-last:after:left-6",
                    viewing && "bg-rail",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "absolute top-7 left-4 z-10 size-2.5 rounded-full ring-4 ring-background sm:left-5",
                      viewing ? "bg-primary ring-accent" : "bg-input",
                    )}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="font-semibold">V{version.number}</strong>
                    {version.id === publishedVersionId && (
                      <span className="rounded-full bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800">
                        已发布
                      </span>
                    )}
                    {viewing && (
                      <span className="rounded-full bg-accent px-2 py-1 text-xs font-semibold text-primary">
                        正在查看
                      </span>
                    )}
                    {!viewing && version.id !== publishedVersionId && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="rounded-lg border-line text-primary"
                        disabled={!onTry}
                        onClick={() => {
                          dialog.current?.close();
                          onTry?.(version.id);
                        }}
                      >
                        试用
                      </Button>
                    )}
                    <time
                      dateTime={version.createdAt}
                      className="w-full text-xs text-muted-foreground tabular-nums sm:ml-auto sm:w-auto sm:text-sm"
                    >
                      {versionTime.format(new Date(version.createdAt))}
                    </time>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed whitespace-pre-wrap text-muted-foreground wrap-anywhere">
                    {origin && !version.description?.includes(origin) && (
                      <span className="block">{origin}</span>
                    )}
                    {version.description || (!origin && "暂无交付说明")}
                  </p>
                </li>
              );
            })}
          </ol>
        )}
      </dialog>
    </>
  );
}

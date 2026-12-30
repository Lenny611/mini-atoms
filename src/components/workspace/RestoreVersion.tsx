import { useRef, useState } from "react";
import type { z } from "zod";
import type { projectDetails } from "@/shared/schemas/projects";
import { Button } from "@/components/ui/button";

type Version = z.infer<typeof projectDetails>["versions"][number];

export function RestoreVersion({
  source,
  published,
  disabled,
  onConfirm,
}: {
  source: Version;
  published: Version;
  disabled: boolean;
  onConfirm: (sourceId: string, publishedId: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // A background refresh must never change the baseline being confirmed.
  const [baseline, setBaseline] = useState(published);

  return (
    <>
      <Button
        size="sm"
        className="rounded-lg"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => {
          setBaseline(published);
          dialog.current?.showModal();
        }}
      >
        恢复此版本
      </Button>
      <dialog
        ref={dialog}
        aria-labelledby="restore-title"
        aria-describedby="restore-description"
        className="m-auto max-h-[85dvh] w-[min(440px,92vw)] rounded-2xl bg-background p-5 text-inherit shadow-2xl backdrop:bg-slate-950/25"
      >
        <h2 id="restore-title" className="text-lg font-semibold">
          恢复历史版本
        </h2>
        <div
          id="restore-description"
          className="mt-3 space-y-3 text-sm leading-relaxed"
        >
          <p>
            将用 <strong>V{source.number}</strong>{" "}
            的应用代码创建新版本。当前发布版
            <strong> V{baseline.number}</strong> 会保留在版本记录中。
          </p>
          <p>
            只恢复代码，不还原业务数据。试用更改会丢弃，旧版代码可能与当前数据不兼容。
          </p>
          <p className="text-muted-foreground">
            确认后会返回当前版，待新版本验证通过并就绪后自动切换。
          </p>
          <p className="text-destructive">
            恢复请求只会排队。升级恢复服务前，无法继续修改此应用。
          </p>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" onClick={() => dialog.current?.close()}>
            取消
          </Button>
          <Button
            disabled={disabled}
            onClick={() => {
              dialog.current?.close();
              onConfirm(source.id, baseline.id);
            }}
          >
            确认恢复
          </Button>
        </div>
      </dialog>
    </>
  );
}

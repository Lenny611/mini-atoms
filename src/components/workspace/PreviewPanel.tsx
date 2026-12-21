import { AppWindow, LoaderCircle } from "lucide-react";

type PreviewProps = {
  projectId: string;
  versionId?: string | null;
  loading: boolean;
  failed: boolean;
};

export function PreviewPanel({
  projectId,
  versionId,
  loading,
  failed,
}: PreviewProps) {
  const Icon = loading ? LoaderCircle : AppWindow;
  return (
    <section
      aria-label="应用预览"
      className="m-2 min-w-0 overflow-hidden rounded-2xl border border-zinc-200 bg-white"
    >
      {versionId ? (
        <iframe
          title="应用预览"
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          className="block size-full border-0"
          src={`/preview/${encodeURIComponent(projectId)}/${encodeURIComponent(versionId)}/index.html`}
        />
      ) : (
        <div
          role="status"
          className="grid h-full place-content-center justify-items-center gap-3 bg-[radial-gradient(#e7e9f0_0.8px,transparent_0.8px)] bg-size-[20px_20px] text-center"
        >
          <div className="mb-2 grid size-16 place-items-center rounded-2xl border border-indigo-100 bg-indigo-50 text-primary">
            <Icon
              aria-hidden
              className={loading ? "size-7 animate-spin" : "size-8"}
              strokeWidth={1.6}
            />
          </div>
          <h2 className="text-lg font-semibold">应用预览</h2>
          <p className="px-4 text-sm text-muted-foreground">
            {loading
              ? "正在读取项目…"
              : failed
                ? "项目加载后即可查看预览"
                : "应用生成后将在这里显示"}
          </p>
        </div>
      )}
    </section>
  );
}

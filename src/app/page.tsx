import { CreatePrompt } from "@/components/home/CreatePrompt";

export default function Home() {
  return (
    <main className="min-h-0 flex-1 overflow-y-auto bg-[radial-gradient(ellipse_55%_44%_at_50%_16%,#e9edff,transparent)] px-5 sm:px-9">
      <div className="mx-auto max-w-[866px] py-9 sm:py-[clamp(20px,calc(30dvh-196px),104px)]">
        <header className="relative isolate mb-6 text-center sm:mb-8">
          <div
            aria-hidden
            className="pointer-events-none absolute -inset-y-20 inset-x-0 -z-10 bg-[radial-gradient(#8b9bc66b_1px,transparent_1px)] bg-size-[17px_17px] mask-[radial-gradient(ellipse,#000,transparent_73%)]"
          />
          <h1 className="text-[clamp(32px,4.55vw,60px)] leading-tight font-extrabold tracking-[-0.05em]">
            把想法变成<span className="text-primary">应用</span>
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
            描述你想做的应用，
            <br className="sm:hidden" />
            生成后直接预览，再用对话继续修改。
          </p>
        </header>
        <CreatePrompt />
      </div>
    </main>
  );
}

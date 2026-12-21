import { Atom, UserRound } from "lucide-react";
import { CreatePrompt } from "@/components/home/CreatePrompt";
import { ProjectList } from "@/components/home/ProjectList";

export default function Home() {
  return (
    <div className="flex h-dvh flex-col sm:flex-row">
      <aside className="flex min-h-0 flex-col border-zinc-200 bg-[#f7f7f8] px-5 py-6 sm:w-[clamp(222px,18vw,300px)] sm:shrink-0 sm:border-r xl:px-7 xl:py-8">
        <h1 className="flex items-center gap-3 text-2xl font-bold tracking-tight xl:text-[28px]">
          <span className="grid size-10 place-items-center rounded-[10px] bg-linear-to-br from-[#526dff] to-[#2945eb] text-white shadow-sm">
            <Atom aria-hidden className="size-7" strokeWidth={1.55} />
          </span>
          mini-atoms
        </h1>
        <nav
          aria-label="我的应用"
          className="mt-6 min-h-0 flex-1 overflow-y-auto sm:mt-10"
        >
          <h2 className="mb-4 text-base text-muted-foreground">我的应用</h2>
          <ProjectList />
        </nav>
        <div className="mt-4 flex items-center gap-3 max-sm:absolute max-sm:top-6 max-sm:right-5 max-sm:mt-0">
          <span className="grid size-9 place-items-center rounded-full bg-zinc-200 text-zinc-600">
            <UserRound aria-hidden className="size-5" />
          </span>
          游客
        </div>
      </aside>
      <main className="grid min-w-0 flex-1 place-items-center px-6 sm:px-[8%]">
        <CreatePrompt />
      </main>
    </div>
  );
}

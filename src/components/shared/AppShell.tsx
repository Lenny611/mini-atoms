"use client";

import { useRef, useSyncExternalStore, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Atom,
  ChevronRight,
  CircleHelp,
  Menu,
  Plus,
  UserRound,
  X,
} from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ProjectList } from "@/components/home/ProjectList";
import { Button } from "@/components/ui/button";
import { projectsQuery } from "@/lib/projects";

const compact = "(width < 72rem)";

function watchWidth(update: () => void) {
  const query = window.matchMedia(compact);
  query.addEventListener("change", update);
  return () => query.removeEventListener("change", update);
}

function Help() {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <Button
        variant="ghost"
        aria-label="使用帮助"
        aria-haspopup="dialog"
        className="rounded-xl text-muted-foreground max-sm:size-10"
        onClick={() => dialog.current?.showModal()}
      >
        <CircleHelp aria-hidden className="size-[18px]" />
        <span className="max-sm:hidden">使用帮助</span>
      </Button>
      <dialog
        ref={dialog}
        aria-labelledby="help-title"
        className="m-auto w-[min(440px,90vw)] rounded-2xl bg-background p-6 text-inherit shadow-2xl backdrop:bg-slate-950/35"
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
      >
        <div className="flex items-center justify-between">
          <h2 id="help-title" className="text-lg font-semibold">
            使用帮助
          </h2>
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭帮助"
            onClick={() => dialog.current?.close()}
          >
            <X aria-hidden />
          </Button>
        </div>
        <ol className="my-4 list-decimal space-y-3 pl-5 text-sm leading-relaxed marker:font-semibold marker:text-primary">
          <li>描述应用的用途、需要记录的数据和想要完成的操作。</li>
          <li>生成后，在预览里试一试按钮、输入框和表单。</li>
          <li>在对话中提出修改。新版本就绪前，仍可操作上一版。</li>
        </ol>
        <p className="rounded-xl bg-rail p-3 text-sm leading-relaxed text-muted-foreground">
          请用同一浏览器和地址访问。清除站点数据可能导致你无法再访问项目，或丢失应用中的记录。
        </p>
      </dialog>
    </>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { projectId } = useParams<{ projectId?: string }>();
  const projects = useQuery(projectsQuery);
  const current = projects.data?.find(({ id }) => id === projectId);
  const drawer = useRef<HTMLDialogElement>(null);
  const narrow = useSyncExternalStore(
    watchWidth,
    () => window.matchMedia(compact).matches,
    () => false,
  );
  const close = () => drawer.current?.close();
  const sidebar = (
    <aside
      aria-label="应用导航"
      className="flex h-full min-h-0 flex-col gap-5 border-r border-line bg-rail px-4 pt-5 pb-4"
    >
      <div className="flex items-center justify-between px-1">
        <Link
          href="/"
          onNavigate={close}
          className="flex items-center gap-2.5 rounded-lg text-xl font-extrabold tracking-tight"
        >
          <span className="grid size-9 place-items-center rounded-[11px] bg-linear-to-br from-[#596aff] to-primary text-white shadow-md shadow-primary/20">
            <Atom aria-hidden className="size-6" strokeWidth={1.6} />
          </span>
          mini-atoms
        </Link>
        {narrow && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭导航"
            onClick={close}
          >
            <X aria-hidden className="size-5" />
          </Button>
        )}
      </div>
      <Button
        asChild
        variant="outline"
        className="h-11 justify-start rounded-xl border-[#d7def1] font-semibold text-primary hover:text-primary"
      >
        <Link
          href="/"
          onNavigate={close}
          onClick={() => {
            if (!projectId) {
              close();
              document
                .querySelector<HTMLTextAreaElement>("main textarea")
                ?.focus();
            }
          }}
        >
          <Plus aria-hidden className="size-[18px]" />
          新建应用
        </Link>
      </Button>
      <nav aria-label="我的应用" className="flex min-h-0 flex-1 flex-col gap-2">
        <h2 className="px-2 text-xs font-semibold text-muted-foreground">
          我的应用
        </h2>
        <div className="overflow-y-auto overscroll-contain py-1">
          <ProjectList
            projects={projects}
            selected={projectId}
            onNavigate={close}
          />
        </div>
      </nav>
      <div className="flex items-center gap-2.5 border-t border-line px-1 pt-4">
        <span className="grid size-8 place-items-center rounded-full bg-[#e9edfc] text-[#4150ae]">
          <UserRound aria-hidden className="size-4" />
        </span>
        <div className="grid gap-0.5">
          <strong className="text-sm font-semibold">游客</strong>
          <span className="text-xs text-muted-foreground">当前浏览器</span>
        </div>
      </div>
    </aside>
  );
  return (
    <div className="grid h-dvh grid-cols-1 overflow-hidden min-[72rem]:grid-cols-[236px_minmax(0,1fr)]">
      {narrow ? (
        <dialog
          key={projectId}
          ref={drawer}
          aria-label="应用导航"
          className="m-0 h-dvh max-h-none w-[min(300px,90vw)] text-inherit backdrop:bg-slate-950/35"
          onClick={(event) => {
            if (event.target === event.currentTarget) close();
          }}
        >
          {sidebar}
        </dialog>
      ) : (
        <div className="min-h-0 max-[72rem]:hidden">{sidebar}</div>
      )}
      <div className="flex min-h-0 min-w-0 flex-col">
        <header className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-line bg-background px-3 sm:min-h-16 sm:px-6 xl:px-10">
          <div className="flex min-w-0 items-center gap-2">
            {narrow && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="打开导航"
                aria-haspopup="dialog"
                onClick={() => drawer.current?.showModal()}
              >
                <Menu aria-hidden className="size-5" />
              </Button>
            )}
            <nav
              aria-label="当前位置"
              className="flex min-w-0 items-center gap-2 text-sm"
            >
              <Link
                href="/"
                className="shrink-0 rounded text-muted-foreground hover:text-primary"
              >
                {projectId ? "创建应用" : "工作台"}
              </Link>
              <ChevronRight
                aria-hidden
                className="size-4 shrink-0 text-slate-400"
              />
              <span
                className="truncate font-semibold"
                aria-current="page"
                title={current?.name}
              >
                {projectId ? current?.name || "应用工作台" : "创建应用"}
              </span>
            </nav>
          </div>
          <Help />
        </header>
        {children}
      </div>
    </div>
  );
}

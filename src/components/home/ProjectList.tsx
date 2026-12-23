"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import { AppWindow, RotateCw } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export function ProjectList({
  projects,
  selected,
  onNavigate,
}: {
  projects: UseQueryResult<{ id: string; name: string }[]>;
  selected?: string;
  onNavigate: () => void;
}) {
  const { data, isPending, isPaused, isFetching, refetch } = projects;
  if (isPaused && !data)
    return (
      <p role="status" className="px-2 py-1 text-sm text-muted-foreground">
        网络已断开，联网后将重新加载
      </p>
    );
  if (isPending)
    return (
      <p role="status" className="px-2 py-1 text-sm text-muted-foreground">
        正在加载应用…
      </p>
    );
  if (!data)
    return (
      <div className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
        <span role="status">应用列表加载失败</span>
        <Button
          variant="ghost"
          size="sm"
          disabled={isFetching}
          onClick={() => refetch()}
          className="text-primary"
        >
          <RotateCw className={isFetching ? "animate-spin" : ""} />
          重试
        </Button>
      </div>
    );
  if (!data.length)
    return <p className="px-2 py-1 text-sm text-muted-foreground">暂无应用</p>;
  return (
    <ul className="space-y-1">
      {data.map(({ id, name }) => (
        <li key={id}>
          <Link
            href={`/workspace/${encodeURIComponent(id)}`}
            title={name}
            aria-current={selected === id ? "page" : undefined}
            onNavigate={onNavigate}
            className="flex min-h-10 items-center gap-2.5 rounded-lg px-2 py-2 text-sm text-[#49516a] hover:bg-accent focus-visible:-outline-offset-2 aria-[current=page]:bg-[#e9edff] aria-[current=page]:font-semibold aria-[current=page]:text-primary"
          >
            <AppWindow className="size-[18px] shrink-0" aria-hidden />
            <span className="truncate">{name}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

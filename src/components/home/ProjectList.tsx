"use client";

import { useQuery } from "@tanstack/react-query";
import { AppWindow, RotateCw } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { projectsQuery } from "@/lib/projects";

export function ProjectList() {
  const { data, isPending, isPaused, isFetching, refetch } =
    useQuery(projectsQuery);
  if (isPaused && !data)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        网络已断开，联网后将重新加载
      </p>
    );
  if (isPending)
    return (
      <p role="status" className="text-sm text-muted-foreground">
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
    return <p className="text-sm text-muted-foreground">暂无应用</p>;
  return (
    <ul className="space-y-1">
      {data.map(({ id, name }) => (
        <li key={id}>
          <Link
            href={`/workspace/${encodeURIComponent(id)}`}
            className="flex items-center gap-3 rounded-lg py-3 hover:bg-accent focus-visible:outline-primary"
          >
            <AppWindow className="size-5 shrink-0" aria-hidden />
            <span className="truncate">{name}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

import { Workspace } from "@/components/workspace/Workspace";
import { notFound } from "next/navigation";

export default async function WorkspacePage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  if (
    !projectId.trim() ||
    /[/\\]/.test(projectId) ||
    projectId === ".." ||
    projectId === "."
  )
    notFound();

  return <Workspace key={projectId} projectId={projectId} />;
}

import type { Prisma } from "@prisma/client";

export function createProject(
  db: Prisma.TransactionClient,
  guestId: string,
  name: string,
) {
  return db.project.create({ data: { guestId, name } });
}

export function readProject(
  db: Prisma.TransactionClient,
  guestId: string,
  projectId: string,
) {
  return db.project.findUnique({
    where: { id: projectId, guestId },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });
}

export function appendMessage(
  db: Prisma.TransactionClient,
  guestId: string,
  projectId: string,
  role: "user" | "assistant",
  content: string,
) {
  return db.project.update({
    where: { id: projectId, guestId },
    data: { messages: { create: { role, content } } },
  });
}

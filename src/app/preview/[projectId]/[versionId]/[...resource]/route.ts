import { previewPolicy } from "@/shared/preview";
import { createHmac } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { NextRequest } from "next/server";
import { getDatabase } from "@/server/lib/prisma";
import { projectFiles } from "@/server/lib/project-files";
import { matchesGuest } from "@/server/services/guest.service";

const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};
function missing() {
  return new Response(null, { status: 404, headers });
}

export async function GET(
  request: NextRequest,
  context: RouteContext<"/preview/[projectId]/[versionId]/[...resource]">,
) {
  const { projectId, versionId, resource } = await context.params;
  const html = resource.length === 1 && resource[0] === "index.html";
  const name = resource.at(-1)!;
  if (
    !html &&
    (resource[0] !== "assets" ||
      ![2, 3].includes(resource.length) ||
      !/^[\w.-]+\.(js|css)$/.test(name))
  )
    return missing();
  const version = await getDatabase().version.findUnique({
    where: {
      id: versionId,
      projectId,
      job: { status: "succeeded" },
      project: { guest: { expiresAt: { gt: new Date() } } },
    },
    select: {
      distPath: true,
      project: { select: { guest: { select: { tokenHash: true } } } },
    },
  });
  if (!version) return missing();
  const hash = version.project.guest.tokenHash;
  // Sandboxed ES modules have a null origin and cannot send the guest cookie.
  // Grant only this version's assets, including relative dynamic imports.
  function grant(until: number) {
    return (
      until +
      "-" +
      createHmac("sha256", hash)
        .update(JSON.stringify([projectId, versionId, until]))
        .digest("hex")
    );
  }
  if (resource.length === 3) {
    const until = Number(resource[1].split("-")[0]);
    if (
      !Number.isSafeInteger(until) ||
      until < Date.now() ||
      grant(until) !== resource[1] ||
      request.headers.get("origin") !== "null"
    )
      return missing();
  } else if (!matchesGuest(request.cookies, hash)) return missing();

  try {
    const root = await projectFiles().existingVersionDirectory(
      projectId,
      versionId,
    );
    const dist = join(root, "dist");
    if (dist !== version.distPath || !(await lstat(dist)).isDirectory())
      return missing();
    const dir = html ? dist : join(dist, "assets");
    if (!(await lstat(dir)).isDirectory()) return missing();
    const path = join(dir, name);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1) return missing();
    if (!html)
      return new Response(new Uint8Array(await readFile(path)), {
        headers: {
          ...headers,
          "Content-Type": name.endsWith(".js") ? "text/javascript" : "text/css",
          "Access-Control-Allow-Origin": "null",
        },
      });
    const prefix = "./assets/" + grant(Date.now() + 3600000) + "/";
    const origin = new URL(
      request.nextUrl.protocol + "//" + request.headers.get("host"),
    ).origin;
    const assets =
      origin + "/preview/" + projectId + "/" + versionId + "/assets/";
    const body = (await readFile(path, "utf8")).replaceAll("./assets/", prefix);
    return new Response(body, {
      headers: {
        ...headers,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `${previewPolicy(assets)}; frame-ancestors 'self'`,
      },
    });
  } catch {
    return missing();
  }
}

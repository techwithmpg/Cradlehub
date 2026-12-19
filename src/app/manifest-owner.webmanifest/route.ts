import { buildWorkspaceManifest } from "@/lib/pwa/workspace-pwa-config";

export const dynamic = "force-static";

export function GET() {
  return Response.json(buildWorkspaceManifest("owner"), {
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
    },
  });
}

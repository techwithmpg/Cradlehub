import "server-only";
import publicFiles from "virtual:cradlehub-public-files";

const files = new Set(publicFiles);

/**
 * Workers have no `public/` folder on disk, so this checks a list made at build
 * time. Replaces src/lib/public/server-image-assets.ts in the Cloudflare build.
 */
export function publicAssetExistsOnServer(urlOrPath: string): boolean {
  if (!urlOrPath.startsWith("/")) return true;
  const path = urlOrPath.split("?")[0]?.split("#")[0] ?? "";
  return files.has(path);
}

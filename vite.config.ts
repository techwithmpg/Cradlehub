import { defineConfig } from "vite";
import vinext from "vinext";
import { cloudflare } from "@cloudflare/vite-plugin";
import { kvDataAdapter } from "@vinext/cloudflare/cache/kv-data-adapter";
import { imagesOptimizer } from "@vinext/cloudflare/images/images-optimizer";
import { createHash } from "node:crypto";
import { patchCssModules } from "vite-css-modules";
import path from "node:path";
import { readdirSync } from "node:fs";
import type { Plugin } from "vite";

const fromRoot = (file: string) => path.join(import.meta.dirname, file);

/** Lists files in public/ at build time, because Workers have no such folder. */
function publicFileList(): Plugin {
  const id = "virtual:cradlehub-public-files";
  return {
    name: "cradlehub-public-files",
    resolveId: (source) => (source === id ? `\0${id}` : undefined),
    load(resolved) {
      if (resolved !== `\0${id}`) return undefined;
      const files = readdirSync(fromRoot("public"), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => {
          const file = path.join(entry.parentPath, entry.name);
          return `/${path.relative(fromRoot("public"), file).replaceAll("\\", "/")}`;
        });
      return `export default ${JSON.stringify(files)}`;
    },
  };
}

export default defineConfig({
  resolve: {
    // Cloudflare-only replacements; `next build` and Vitest use the originals.
    alias: [
      { find: /^sharp$/, replacement: fromRoot("src/cloudflare/sharp.ts") },
      {
        find: "@/lib/public/server-image-assets",
        replacement: fromRoot("src/cloudflare/server-image-assets.ts"),
      },
      {
        find: "next/dist/client/components/router-reducer/router-reducer-types",
        replacement: fromRoot("src/cloudflare/prefetch-kind.ts"),
      },
    ],
  },
  plugins: [
    publicFileList(),
    patchCssModules({ exportMode: "default" }),
    vinext({
      images: { optimizer: imagesOptimizer() },
      cache: { data: { ...kvDataAdapter(), adapter: fromRoot("src/cloudflare/kv-cache.ts") } },
    }),
    cloudflare({
      viteEnvironment: {
        name: "rsc",
        childEnvironments: ["ssr"],
      },
    }),
  ],
  css: {
    modules: {
      generateScopedName(name: string, filename: string) {
        const relativePath = path.relative(import.meta.dirname, filename.replace(/\?.*$/, "")).replaceAll("\\", "/");
        return `_${name}_${createHash("sha256").update(relativePath).digest("hex").slice(0, 7)}`;
      },
    },
  },
});

import { fileURLToPath } from "node:url";
import { configDefaults, defaultInclude, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    include: defaultInclude.flatMap((pattern) => [`src/${pattern}`, `tests/${pattern}`]),
    exclude: [
      ...configDefaults.exclude,
      "**/.next/**",
      "**/.tmp/**",
      "**/.claude/**",
      "**/.worktrees/**",
      "**/.gate32-release-476bedbf/**",
    ],
  },
});

import { defineConfig, configDefaults } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // The bundled docs (src/docs) import files one level up; see vite.config.ts.
  server: { fs: { allow: [".."] } },
  test: {
    environment: "jsdom",
    globals: true,
    css: false,
    // Playwright specs live in e2e/ and import @playwright/test — keep vitest out.
    exclude: [...configDefaults.exclude, "e2e/**"],
    coverage: {
      provider: "v8",
      reporter: ["text", "text-summary", "json-summary", "lcov", "html"],
      reportsDirectory: "./coverage",
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        ...configDefaults.coverage?.exclude ?? [],
        "src/main.tsx",
        "src/vite-env.d.ts",
        "src/**/*.d.ts",
        "src/**/*.test.{ts,tsx}",
      ],
      // Baseline gate: fails the build on regressions below current coverage,
      // with a small buffer for run-to-run variance. Raise as coverage grows.
      thresholds: {
        lines: 25,
        statements: 24,
        functions: 22,
        branches: 18,
      },
    },
  },
});

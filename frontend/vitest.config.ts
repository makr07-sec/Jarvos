import { defineConfig, configDefaults } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    css: false,
    // Playwright specs live in e2e/ and import @playwright/test — keep vitest out.
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
});

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Vite config for the Tauri shell. Release builds load the SPA from dist/
// (frontendDist); dev loads it from the fixed port in tauri.conf.json's devUrl.
export default defineConfig({
  plugins: [react()],
  // Relative base so the bundle resolves under Tauri's custom asset protocol.
  base: "./",
  build: { outDir: "dist", target: "es2020" },
  server: { port: 5173, strictPort: true },
});

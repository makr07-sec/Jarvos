import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Shared Vite config for desktop (Tauri) and mobile (Capacitor). Both load the
// same built SPA from dist/. Tauri expects a fixed port + relative base.
export default defineConfig({
  plugins: [react()],
  // Relative base so the bundle works from file:// (Tauri) and capacitor://.
  base: "./",
  build: { outDir: "dist", target: "es2020" },
  server: { port: 5173, strictPort: true },
});

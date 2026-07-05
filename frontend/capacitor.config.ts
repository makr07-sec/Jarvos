import type { CapacitorConfig } from "@capacitor/cli";

// Mobile shell config. Run `npx cap add android` / `npx cap add ios` to
// generate the native projects, then `npm run build && npx cap sync`.
const config: CapacitorConfig = {
  appId: "org.helveticlabs.{{PROJECT_NAME}}",
  appName: "{{PROJECT_NAME}}",
  webDir: "dist",
  server: {
    androidScheme: "https",
  },
};

export default config;

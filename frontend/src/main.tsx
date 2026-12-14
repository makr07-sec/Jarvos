import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
// Self-hosted fonts — the core loop must run with zero network egress.
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/space-grotesk/400.css";
import "@fontsource/space-grotesk/500.css";
import "@fontsource/space-grotesk/600.css";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("Root element #root not found"); // i18n-ignore: developer error

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

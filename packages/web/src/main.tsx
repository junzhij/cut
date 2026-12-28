import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/app.css";
import { App } from "./App";
import { installWebMcpShim } from "./lib/webmcpBridge";
import { applyDocumentTheme, useUiStore } from "./stores/uiStore";

// Must run BEFORE <StudioApp> mounts so <StudioAgentTools /> registers with our bridge
installWebMcpShim();
applyDocumentTheme(useUiStore.getState().theme);

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

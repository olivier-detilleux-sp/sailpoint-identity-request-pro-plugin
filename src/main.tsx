import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Fonts are bundled: the plugin CSP blocks external stylesheets such as Google
// Fonts. Inter (the ISC font) is declared in index.css; this is the monospace
// face used for technical ids.
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import App from "./App.tsx";
import { PluginProvider } from "./plugin/PluginProvider.tsx";
import "./plugin/theme";
import "./index.css";
import { loadPluginConfig } from "./pluginConfig.ts";

// The runtime settings (public/plugin-config.json) are read before the first render.
loadPluginConfig().finally(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <PluginProvider>
        <App />
      </PluginProvider>
    </StrictMode>,
  );
});

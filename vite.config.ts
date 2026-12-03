import fs from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { defineConfig } from "vite";

/**
 * Dev-server document headers (Content-Security-Policy, Permissions-Policy).
 *
 * `sail ui-plugins create` / `link` print `devDocumentHeaders`: save that JSON
 * object in `.plugin-dev-headers.json` (git-ignored, tenant specific) so the
 * local server enforces the same CSP as the production CDN. Restart the dev
 * server after every create / link / push-manifest.
 */
const headersFile = path.resolve(__dirname, ".plugin-dev-headers.json");
const devHeaders: Record<string, string> = fs.existsSync(headersFile)
  ? JSON.parse(fs.readFileSync(headersFile, "utf8"))
  : {};

export default defineConfig(({ command }) => ({
  // Relative asset URLs are mandatory: the bundle is served from a CDN path,
  // not from the root of a web server.
  base: "./",
  plugins: [
    // In dev, @vitejs/plugin-react injects an INLINE <script type="module">
    // (React Fast Refresh preamble) into index.html. The plugin CSP is
    // `script-src 'self'` (no 'unsafe-inline'), so the browser blocks it and the
    // app stays blank. JSX is compiled by esbuild (tsconfig "jsx": "react-jsx"),
    // at the cost of full reloads instead of Fast Refresh. The production build
    // has no inline script, so it keeps the React plugin.
    ...(command === "serve" ? [] : [react()]),
    tailwindcss(),
    basicSsl(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
  server: {
    // Must match `build.port` in sp-ui-plugin.json. ISC loads https://localhost:<port>.
    port: 4200,
    strictPort: true,
    headers: devHeaders,
  },
  build: {
    // Must match `build.outDir` in sp-ui-plugin.json and contain index.html at its root.
    outDir: "dist",
    emptyOutDir: true,
  },
}));

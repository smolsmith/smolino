// Renderer only. The main process is built by vite.main.config.ts (contract U4 S3, `npm run
// build` runs both); the preload script is not built: src/preload/index.cjs is plain CommonJS.
// Contract F1 (docs/decisions/0012): --mode pro builds the paid edition's page, with the
// "smolino-pro" condition (#page-extras in app/package.json -> src/renderer/pro/extras.tsx).
import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  root: "src/renderer",
  base: "./",                       // loaded from a file: URL
  plugins: [react()],
  resolve: { conditions: mode === "pro" ? [...defaultClientConditions, "smolino-pro"] : [...defaultClientConditions] },
  // No source maps (they would carry the sources; stated, not left to vite's default).
  build: { outDir: "../../dist/renderer", emptyOutDir: true, sourcemap: false },
}));

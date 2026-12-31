import { readFileSync } from "node:fs";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
export default defineConfig({
  build: {
    rolldownOptions: {
      input: { main: "index.html", Capture: "capture.html" },
      output: {
        codeSplitting: {
          groups: [
            {
              name: "canvasExtensions",
              includeDependenciesRecursively: false,
              test: /src\/canvas\/(advanced|mixed|ownership)\.ts$/,
            },
          ],
        },
      },
    },
  },
  plugins: [
    react(),
    tailwind(),
    {
      name: "pdf-symbol-fonts",
      apply: "build",
      generateBundle() {
        for (const name of [
          "FoxitSymbol.pfb",
          "FoxitDingbats.pfb",
          "LICENSE_FOXIT",
        ]) {
          this.emitFile({
            type: "asset",
            fileName: "pdf-fonts/" + name,
            source: readFileSync(
              "node_modules/pdfjs-dist/standard_fonts/" + name,
            ),
          });
        }
      },
    },
  ],
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  test: { environment: "jsdom", include: ["src/**/*.test.{ts,tsx}"] },
});

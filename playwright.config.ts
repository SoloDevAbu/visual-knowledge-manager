import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests",
  reporter: process.env.GITHUB_ACTIONS ? [["dot"], ["github"]] : undefined,
  use: {
    baseURL: "http://127.0.0.1:4173",
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  },
  webServer: {
    gracefulShutdown: { signal: "SIGINT", timeout: 3000 },
    command: "vite preview --host 127.0.0.1 --strictPort --port 4173",
    url: "http://127.0.0.1:4173",
  },
});

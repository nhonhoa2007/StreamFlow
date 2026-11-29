import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const jwtSecret = "streamflow-browser-tests-use-only-on-local-demo";
const adminPassword = "StreamFlow-Demo-Tests-2026";
process.env.STREAMFLOW_DEMO_JWT_SECRET = jwtSecret;
process.env.STREAMFLOW_DEMO_ADMIN_PASSWORD = adminPassword;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  outputDir: "./.next/playwright-results",
  use: {
    baseURL: "http://127.0.0.1:13001",
    browserName: "chromium",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "make demo",
    cwd: fileURLToPath(new URL("../../../", import.meta.url)),
    url: "http://127.0.0.1:13001/",
    env: {
      STREAMFLOW_DEMO_JWT_SECRET: jwtSecret,
      STREAMFLOW_DEMO_ADMIN_PASSWORD: adminPassword,
      // Parallel synthetic accounts all arrive from loopback. Admission policy
      // is exercised separately by the API and real NGINX integration checks.
      API_RATE_LIMIT_MAX: "10000",
    },
    gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    timeout: 600000,
  },
});

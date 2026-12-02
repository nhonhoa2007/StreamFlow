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
      // Keep browser fixtures isolated from common local Redis/Postgres ports.
      STREAMFLOW_DEMO_POSTGRES_PORT: "15433",
      STREAMFLOW_DEMO_REDIS_PORT: "16380",
      STREAMFLOW_DEMO_STORAGE_PORT: "19001",
      // Parallel synthetic accounts all arrive from loopback. Admission policy
      // is exercised separately by the API and real NGINX integration checks.
      API_RATE_LIMIT_MAX: "10000",
    },
    gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    timeout: 600000,
  },
});

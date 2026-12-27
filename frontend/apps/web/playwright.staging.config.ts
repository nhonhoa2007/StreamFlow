import { tmpdir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import { stagingState } from "./e2e/staging-state";

const state = stagingState();
const repository = fileURLToPath(new URL("../../../", import.meta.url));
const evidenceDir = resolve(
  process.env.STREAMFLOW_STAGING_ARTIFACTS_DIR ??
    resolve(tmpdir(), "streamflow-staging-browser-evidence"),
);
const evidenceRelative = relative(repository, evidenceDir);
if (
  evidenceRelative !== ".." &&
  !evidenceRelative.startsWith(`..${sep}`) &&
  !isAbsolute(evidenceRelative)
)
  throw new Error("Staging browser evidence must be written outside the Git repository.");

// This targets an already deployed staging stack. It never starts `make demo`.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/staging.smoke.ts",
  outputDir: resolve(evidenceDir, "results"),
  reporter: [["list"], ["json", { outputFile: resolve(evidenceDir, "report.json") }]],
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: state.webBase,
    browserName: "chromium",
    ignoreHTTPSErrors: true,
    viewport: { width: 1365, height: 900 },
    launchOptions: {
      args: ["--autoplay-policy=no-user-gesture-required"],
      // Pace smoke test actions to stay within the staging edge request budget.
      slowMo: 250,
    },
    // Auth forms and network traces contain credentials/tokens. Keep automatic
    // artifacts off; tests explicitly capture only public guest screenshots.
    trace: "off",
    screenshot: "off",
    video: "off",
  },
});

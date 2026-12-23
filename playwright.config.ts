import { defineConfig } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3100);
const BASE_URL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 420_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  outputDir: "test-results",
  use: {
    baseURL: BASE_URL,
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        launchOptions: {
          executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
          // WebGL through SwiftShader: the scene renders without a GPU.
          args: ["--no-sandbox", ...(process.env.E2E_CHROMIUM_PATH ? ["--no-zygote", "--in-process-gpu", "--use-gl=angle"] : []), "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
        },
      },
    },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `npm run start -- -H 127.0.0.1 -p ${PORT}`,
        url: `${BASE_URL}/api/health`,
        reuseExistingServer: true,
        timeout: 180_000,
      },
});

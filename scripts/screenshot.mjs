// Dev-only capture script. Install the one dev dependency first (`npm install`), then:
//   node scripts/screenshot.mjs
// It starts the app in-process, captures, closes the server and exits, so no process is left
// listening. BONK_RUN / USDC_RUN / UNLISTED_RUN pick the runs to capture.
import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/server.ts";

const config = loadConfig(process.env);
const server = createApp(config);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const runs = {
  bonk: process.env.BONK_RUN ?? process.env.RUN_ID,
  usdc: process.env.USDC_RUN,
  unlisted: process.env.UNLISTED_RUN,
};
if (!runs.bonk) {
  console.error("set BONK_RUN (or RUN_ID) to the run to capture");
  process.exit(2);
}

const outDir = new URL("../screenshots/", import.meta.url).pathname;
await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 980 }, deviceScaleFactor: 1, colorScheme: "dark" });
const page = await context.newPage();

async function shot(path, file, options = {}) {
  await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(400);
  if (options.click) {
    await page.click(options.click);
    await page.waitForTimeout(600);
  }
  await page.screenshot({ path: `${outDir}${file}`, fullPage: options.fullPage ?? false });
  console.log(`captured ${file}`);
}

await shot("/", "dashboard.png");
await shot(`/run/${runs.bonk}`, "memo.png");
await shot(`/run/${runs.bonk}`, "memo-citation.png", { click: ".memo .fact" });
if (runs.usdc) await shot(`/run/${runs.usdc}`, "usdc-memo.png");
if (runs.unlisted) await shot(`/run/${runs.unlisted}`, "unlisted-memo.png");
await shot(`/run/${runs.bonk}/audit?verify=1`, "audit.png", { fullPage: true });
await shot("/runs", "runs.png");

await browser.close();
server.closeAllConnections();
await new Promise((resolve) => server.close(resolve));
process.exit(0);

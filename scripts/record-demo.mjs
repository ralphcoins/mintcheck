// Dev-only demo recorder. Produces a captioned screen recording of stored runs:
//   npm install                     # fetches Playwright, the only dev dependency
//   BONK_RUN=… USDC_RUN=… UNLISTED_RUN=… node scripts/record-demo.mjs
// It starts the app in-process, records, closes the server and exits. Writes
// demo/mintcheck-demo.webm and demo/mintcheck-demo.mp4; ffmpeg is needed to convert.
import { chromium } from "playwright";
import { mkdir, rm, rename } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/server.ts";

const config = loadConfig(process.env);
const server = createApp(config);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const runs = {
  bonk: process.env.BONK_RUN,
  usdc: process.env.USDC_RUN,
  unlisted: process.env.UNLISTED_RUN,
};
if (!runs.bonk || !runs.usdc || !runs.unlisted) {
  console.error("set BONK_RUN, USDC_RUN and UNLISTED_RUN");
  process.exit(2);
}

const outDir = new URL("../demo/", import.meta.url).pathname;

async function runFacts(id) {
  const response = await fetch(`${base}/api/run/${id}`);
  if (!response.ok) throw new Error(`run ${id} not found`);
  const record = await response.json();
  const fact = (key) => record.facts.find((entry) => entry.key === key);
  return {
    record,
    display: (key, fallback = "not verified") => fact(key)?.display ?? fallback,
    bucket: record.verdict.bucket.toLowerCase(),
    score: String(record.verdict.score),
    checks: String(record.checks.length),
    figures: String(record.grounding.figures),
    requests: String(record.requests.length),
  };
}

const bonk = await runFacts(runs.bonk);
const usdc = await runFacts(runs.usdc);
const unlisted = await runFacts(runs.unlisted);

await mkdir(outDir, { recursive: true });
const videoDir = `${outDir}raw`;
await rm(videoDir, { recursive: true, force: true });
await mkdir(videoDir, { recursive: true });

// The caption bar is installed as a real element and re-installed after every navigation,
// so it survives the app's own document writes instead of racing them.
const INSTALL = () => {
  const root = document.documentElement;
  if (!root) return;
  if (!document.getElementById("demo-caption-style")) {
    const style = document.createElement("style");
    style.id = "demo-caption-style";
    style.textContent = `
      #demo-caption { position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483647;
        background: linear-gradient(180deg, rgba(6,9,12,0.90), rgba(6,9,12,0.98));
        border-top: 1px solid #2a3642; color: #eef4fb; font: 500 21px/1.35 Inter, system-ui, sans-serif;
        padding: 16px 34px 20px; letter-spacing: 0.1px; }
      #demo-caption b { color: #5cc8ff; font-weight: 700; }
      #demo-caption span { display: block; font: 400 14px/1.4 ui-monospace, monospace; color: #8d9aa8; margin-top: 6px; }
      #demo-badge { position: fixed; top: 14px; right: 18px; z-index: 2147483646; color: #5cc8ff;
        font: 700 13px/1 ui-monospace, monospace; letter-spacing: 0.14em; opacity: 0.85; }
    `;
    root.appendChild(style);
  }
  if (!document.getElementById("demo-caption")) {
    const bar = document.createElement("div");
    bar.id = "demo-caption";
    bar.textContent = "MintCheck";
    root.appendChild(bar);
  }
  if (!document.getElementById("demo-badge")) {
    const badge = document.createElement("div");
    badge.id = "demo-badge";
    badge.textContent = "MINTCHECK";
    root.appendChild(badge);
  }
};

const browser = await chromium.launch({ args: ["--disable-dev-shm-usage", "--disable-gpu"] });
const context = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  colorScheme: "dark",
  recordVideo: { dir: videoDir, size: { width: 1280, height: 720 } },
});
await context.addInitScript(INSTALL);
const page = await context.newPage();
const video = page.video();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function install() {
  await page.evaluate(INSTALL);
}

async function caption(html) {
  await install();
  const applied = await page.evaluate((text) => {
    const bar = document.getElementById("demo-caption");
    if (!bar) return false;
    bar.innerHTML = text;
    return true;
  }, html);
  if (!applied) throw new Error("caption bar missing");
}

async function open(path) {
  await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  await install();
}

async function card(headline, sub, ms = 8000, captionHtml = "") {
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
    html, body { margin: 0; height: 100%; background: #0a0c0f; color: #eef4fb; font-family: Inter, system-ui, sans-serif; }
    .wrap { height: 100%; display: flex; flex-direction: column; justify-content: center; padding: 0 84px; gap: 22px; }
    h1 { font-size: 52px; line-height: 1.1; margin: 0; letter-spacing: -0.02em; max-width: 18ch; }
    h1 em { color: #5cc8ff; font-style: normal; }
    p { font-size: 21px; color: #9fb0c0; margin: 0; max-width: 52ch; }
    .tag { font: 700 13px/1 ui-monospace, monospace; letter-spacing: 0.16em; color: #5cc8ff; }
  </style></head><body><div class="wrap">
    <div class="tag">MINTCHECK · SOLANA TOKEN DUE DILIGENCE</div>
    <h1>${headline}</h1>
    <p>${sub}</p>
  </div></body></html>`);
  await install();
  if (captionHtml) await caption(captionHtml);
  await sleep(ms);
}

async function scrollTo(y, ms = 1600, steps = 24) {
  const from = await page.evaluate(() => window.scrollY);
  for (let step = 1; step <= steps; step += 1) {
    await page.evaluate((v) => window.scrollTo(0, v), from + ((y - from) * step) / steps);
    await sleep(ms / steps);
  }
}

await card(
  "Every number in the memo is a <em>citation</em>.",
  "MintCheck does due diligence on a Solana token: the market, the DEX pools and the mint account itself. Every figure links to the API response that produced it.",
  9000,
  "<b>MintCheck.</b> A pre-trade checklist for a Solana token: Coingecko market data, GeckoTerminal pool and holder data, and the mint account itself.<span>all three sources public · no key required</span>",
);

await open("/");
await caption("<b>A watchlist agent.</b> Every card is a stored run: a verdict, a score and the checks behind it. Nothing is recomputed in the browser.<span>read-only · no wallet · no key · no transaction</span>");
await sleep(6000);
await scrollTo(520, 2200);
await sleep(1200);

await open(`/run/${runs.bonk}`);
await caption(`<b>Bonk, replayed from a stored run.</b> ${bonk.checks} deterministic checks, ${bonk.score} out of 100, ${bonk.bucket} risk, and ${bonk.figures} figures each traced to the response behind it.`);
await sleep(6000);
await scrollTo(760, 2600);
await sleep(1000);
await caption("<b>Market facts come from Coingecko;</b> Solana liquidity and pool depth from GeckoTerminal's pool data.");
await sleep(4200);
await scrollTo(1750, 2600);
await sleep(1000);
await caption(`<b>Holder concentration, from GeckoTerminal's public token-info endpoint:</b> ${bonk.display("gt.holders")} holders indexed, the top ten holding ${bonk.display("gt.top10_share")}.`);
await sleep(6000);
await scrollTo(2350, 2400);
await sleep(800);
await caption("<b>Mint authority, freeze authority and Token-2022 extensions</b> are read from the mint account itself, then cross-checked against a second source.");
await sleep(5000);

await open(`/run/${runs.usdc}`);
await caption(`<b>USDC, whose supply is split across chains.</b> The supply check reconciles against GeckoTerminal's <i>Solana</i> supply, never Coingecko's all-chain total.`);
await sleep(6500);
await scrollTo(900, 2600);
await sleep(1000);
await caption(`<b>${usdc.display("rpc.supply_delta")} apart</b> against a ${usdc.display("policy.supply_tolerance")} tolerance, and the memo names the basis it compared against. Verdict: ${usdc.bucket} risk, ${usdc.score}.`);
await sleep(6000);
await scrollTo(1900, 2600);
await sleep(800);
await caption("<b>A live mint authority on a stablecoin is expected context, not a rug signal:</b> it is reported as information, with the reason, instead of failing the token.");
await sleep(5500);

await open(`/run/${runs.unlisted}`);
await caption(`<b>A mint Coingecko does not list.</b> It still gets a memo: onchain data only, every gap named with its reason, and no figure invented to fill one.`);
await sleep(6500);
await scrollTo(1500, 2800);
await sleep(1000);
await caption(`<b>Supply is not comparable here, so it says so</b> instead of computing a gap against zero. ${unlisted.checks} checks, ${unlisted.bucket} risk, ${unlisted.score}.`);
await sleep(5500);

await open(`/run/${runs.bonk}/audit?verify=1`);
await caption("<b>The audit trail.</b> Every request with its URL, fetch time and SHA-256, every fact with the JSON path it was read from, and a live re-verification.");
await sleep(6000);
await scrollTo(820, 2600);
await sleep(1000);
await caption(`<b>${bonk.requests} requests, every hash matches, every source figure re-derived from its path.</b> A run with one untraced figure is refused, not published.`);
await sleep(5500);

await card(
  "Read-only by construction. <em>Grounded by test.</em>",
  "npm run check -- BONK · npm start · npm test · npm run verify -- &lt;run id&gt;. MIT licensed, built by an AI coding agent, with every run stored so a judge can re-verify it.",
  9000,
  "<b>MIT licensed, and built by an AI coding agent</b> under a human author's direction. Every run it makes is stored with its responses, so anyone can re-verify it.<span>repository link in the submission form · MIT</span>",
);

await page.close();
await context.close();
await browser.close();
server.closeAllConnections();
await new Promise((resolve) => server.close(resolve));

const webm = await video.path();
const finalWebm = `${outDir}mintcheck-demo.webm`;
await rename(webm, finalWebm);
execFileSync("ffmpeg", [
  "-y", "-i", finalWebm,
  "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "23", "-preset", "medium", "-movflags", "+faststart",
  `${outDir}mintcheck-demo.mp4`,
], { stdio: "inherit" });
await rm(videoDir, { recursive: true, force: true });
console.log(`wrote ${outDir}mintcheck-demo.mp4`);

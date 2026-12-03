// Dev-only UI verification. Layout assertions rather than eyeballs:
//   node scripts/check-ui.mjs
import { chromium } from "playwright";

const base = process.env.BASE_URL ?? "http://localhost:4173";
const runId = process.env.RUN_ID;
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 980 }, colorScheme: "dark" });
const page = await context.newPage();
const failures = [];

async function check(path, label, fn) {
  await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(200);
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  if (overflow.scroll > overflow.client + 1) failures.push(`${label}: horizontal overflow ${overflow.scroll} > ${overflow.client}`);
  const body = await page.evaluate(() => document.body.innerText);
  if (/undefined|NaN|\[object Object\]/.test(body)) failures.push(`${label}: body text contains undefined/NaN/[object Object]`);
  if (/__EVIDENCE__|\{\{f\d+\}\}/.test(body)) failures.push(`${label}: unresolved placeholder in body text`);
  const result = await fn(body);
  if (result) failures.push(`${label}: ${result}`);
  console.log(`checked ${label} (${body.length} chars)`);
}

await check("/", "dashboard", async (body) => {
  if (!/data provided by coingecko/i.test(body)) return "missing Coingecko attribution";
  if (!/on-chain data provided by geckoterminal/i.test(body)) return "missing GeckoTerminal attribution";
  if (!/watchlist/i.test(body)) return "missing watchlist";
  const nav = await page.locator("header nav a").count();
  if (nav < 4) return `nav has ${nav} links`;
  const cards = await page.locator(".card.watch").count();
  if (cards < 3) return `expected 3 watchlist cards, got ${cards}`;
  return null;
});

if (runId) {
  await check(`/run/${runId}`, "memo", async (body) => {
    const facts = await page.locator(".fact").count();
    if (facts < 40) return `expected many citation chips, got ${facts}`;
    if (!/data provided by coingecko/i.test(body)) return "missing attribution in memo";
    if (!/provenance/i.test(body)) return "missing provenance section";
    if (!/Grounding: \d+ figures, \d+ traced, 0 untraced/.test(body)) return "grounding line not visible";
    const sidebar = await page.locator("#evidence .facts li").count();
    if (sidebar < 30) return `evidence sidebar has ${sidebar} facts`;
    return null;
  });

  await page.click(".memo .fact");
  await page.waitForTimeout(300);
  const drawerOpen = await page.locator("#drawer").isVisible();
  if (!drawerOpen) failures.push("memo: citation drawer did not open");
  const drawerText = await page.locator("#drawer-body").innerText();
  if (!/JSON path|Formula|policy/.test(drawerText)) failures.push("memo: drawer has no path/formula detail");
  if (!/SHA-256/.test(drawerText)) failures.push("memo: drawer has no hash");
  console.log(`checked drawer (${drawerText.length} chars)`);

  await check(`/run/${runId}/audit?verify=1`, "audit", async (body) => {
    if (!/verification passed/i.test(body)) return "verification did not pass";
    if (!/<nothing>/.test("") && !/hash-verified/.test(body)) return "no hash-verified count";
    const rows = await page.locator("table.list tbody tr").count();
    if (rows < 20) return `audit tables have ${rows} rows`;
    return null;
  });

  await check(`/run/${runId}/evidence/req_0001`, "evidence", async () => null);
  const evidenceType = await page.evaluate(() => document.contentType);
  if (!/json/.test(evidenceType)) failures.push(`evidence page content-type is ${evidenceType}`);
}

await check("/how", "how", async (body) => (body.includes("How it works") ? null : "missing heading"));
await check("/api", "api", async (body) => (body.includes("/api/run/:id") ? null : "missing endpoints"));
await check("/api/health", "health", async (body) => (body.includes('"ok": true') ? null : "health not ok"));

await page.goto(`${base}/`, { waitUntil: "networkidle" });
const theme = await page.evaluate(() => {
  const parse = (value) => {
    const parts = value.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
    return parts.slice(0, 3);
  };
  const luminance = ([r, g, b]) => {
    const channel = (v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const ratio = (a, b) => {
    const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (l1 + 0.05) / (l2 + 0.05);
  };
  const body = getComputedStyle(document.body);
  const muted = document.querySelector(".muted");
  const ledger = document.querySelector(".muted") ? getComputedStyle(muted) : body;
  return {
    background: body.backgroundColor,
    text: body.color,
    textContrast: Number(ratio(parse(body.color), parse(body.backgroundColor)).toFixed(2)),
    mutedContrast: Number(ratio(parse(ledger.color), parse(body.backgroundColor)).toFixed(2)),
    topbar: document.querySelector(".topbar")?.getBoundingClientRect().height ?? 0,
  };
});
console.log(`theme ${JSON.stringify(theme)}`);
if (theme.textContrast < 7) failures.push(`dashboard: text contrast ${theme.textContrast} is below 7`);
if (theme.mutedContrast < 4) failures.push(`dashboard: muted contrast ${theme.mutedContrast} is below 4`);
if (theme.topbar > 90) failures.push(`dashboard: topbar is ${theme.topbar}px tall`);

if (runId) {
  await page.goto(`${base}/run/${runId}`, { waitUntil: "networkidle" });
  const geometry = await page.evaluate(() => {
    const memo = document.querySelector("article.memo");
    const aside = document.querySelector(".evidence");
    const chip = document.querySelector(".fact");
    return {
      memoWidth: memo ? memo.getBoundingClientRect().width : 0,
      asideWidth: aside ? aside.getBoundingClientRect().width : 0,
      chipDisplay: chip ? getComputedStyle(chip).display : "none",
      chipColor: chip ? getComputedStyle(chip).borderBottomColor : "",
    };
  });
  console.log(`memo geometry ${JSON.stringify(geometry)}`);
  if (geometry.memoWidth > 820) failures.push(`memo: column is ${geometry.memoWidth}px wide, too wide to read`);
  if (geometry.asideWidth < 280) failures.push(`memo: evidence sidebar is ${geometry.asideWidth}px wide`);
  if (!/rgb/.test(geometry.chipColor)) failures.push("memo: citation chips are not underlined with a colour");
}

await browser.close();
if (failures.length > 0) {
  console.error("FAILURES:");
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log("UI checks passed");

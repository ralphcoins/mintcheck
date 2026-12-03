import test from "node:test";
import assert from "node:assert/strict";
import { runCheck } from "../src/analyze.ts";
import { renderMemo } from "../src/memo.ts";
import { factsFromRecord } from "../src/server.ts";
import { loadRun, runDir, saveRun, verifyRun } from "../src/store.ts";
import { loadFixture, tempConfig } from "./helpers.ts";

const NOW = Date.parse("2026-12-03T04:43:00Z");

test("a recorded BONK run rebuilds into a fully grounded memo", async () => {
  const config = await tempConfig();
  const fixtures = await loadFixture("bonk");
  const bundle = await runCheck("BONK", config, { fixtures, now: () => NOW });

  assert.equal(bundle.record.identity.symbol, "BONK");
  assert.equal(bundle.record.identity.mint, "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
  assert.equal(bundle.record.grounding.ok, true);
  assert.equal(bundle.record.grounding.untraced, 0);
  assert.ok(bundle.record.grounding.figures >= 50, `expected many figures, got ${bundle.record.grounding.figures}`);
  assert.equal(bundle.record.checks.length, 16);
  assert.equal(bundle.record.mode, "fixture");

  const fact = (key: string) => bundle.record.facts.find((entry) => entry.key === key);
  assert.equal(fact("rpc.mint_authority")?.display, "revoked");
  assert.ok(fact("cmp.category"), "comparables should resolve a Coingecko category id");
  assert.ok(fact("cmp.median_mcap"), "comparables should produce a category median");
  assert.ok(fact("cmp.position"), "comparables should place the coin in its category");

  const rendered = renderMemo(bundle.record.sections, factsFromRecord(bundle.record));
  assert.match(rendered.text, /Data provided by Coingecko/);
  assert.match(rendered.text, /On-chain data provided by GeckoTerminal/);
  assert.doesNotMatch(rendered.text, /undefined|NaN/);
});

test("a stored run reloads, verifies its hashes and survives tampering detection", async () => {
  const config = await tempConfig();
  const fixtures = await loadFixture("bonk");
  const bundle = await runCheck("BONK", config, { fixtures, now: () => NOW });
  await saveRun(config.dataDir, bundle);

  const loaded = await loadRun(config.dataDir, bundle.record.id);
  assert.equal(loaded.record.id, bundle.record.id);
  assert.ok(Object.keys(loaded.responses).length >= 6);

  const report = await verifyRun(config.dataDir, bundle.record.id);
  assert.equal(report.ok, true);
  assert.equal(report.problems.length, 0);
  assert.equal(report.grounding.untraced, 0);

  const target = Object.keys(loaded.responses)[0];
  const path = `${runDir(config.dataDir, bundle.record.id)}/responses/${target}.json`;
  const { writeFile, readFile } = await import("node:fs/promises");
  const original = await readFile(path, "utf8");
  await writeFile(path, original + "\n");
  const tampered = await verifyRun(config.dataDir, bundle.record.id);
  assert.equal(tampered.ok, false);
  assert.ok(tampered.problems.some((problem) => problem.includes("does not match its recorded hash")));
});

test("a GeckoTerminal outage degrades to not-verified instead of inventing liquidity", async () => {
  const config = await tempConfig();
  const fixtures = await loadFixture("bonk");
  const degraded: typeof fixtures = {};
  for (const [url, entry] of Object.entries(fixtures)) {
    if (url.includes("geckoterminal.com")) {
      degraded[url] = { status: 429, body: { status: "error", message: "rate limited" } };
      continue;
    }
    degraded[url] = entry;
  }
  const bundle = await runCheck("BONK", config, { fixtures: degraded, now: () => NOW });
  assert.equal(bundle.record.grounding.ok, true);
  assert.equal(bundle.record.mode, "fixture");
  const liquidity = bundle.record.checks.find((check) => check.id === "liquidity_depth");
  assert.equal(liquidity?.status, "skipped");
  assert.equal(bundle.record.facts.some((fact) => fact.key === "gt.reserve"), false);
  assert.ok(bundle.record.unverified.some((item) => item.title === "Onchain DEX data"));
  const rendered = renderMemo(bundle.record.sections, factsFromRecord(bundle.record));
  assert.match(rendered.text, /not verified/i);
  assert.equal(bundle.record.grounding.untraced, 0);
});

test("the watch daemon alerts on a verdict change and writes state", async () => {
  const config = await tempConfig();
  const fixtures = await loadFixture("bonk");
  const { watchTick } = await import("../src/watch.ts");
  const state = { tokens: {} };
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  await watchTick(config, ["BONK"], state, log, { fixtures, now: () => NOW });
  const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  assert.ok(state.tokens[mint], "state should record the mint");
  assert.ok(lines.some((line) => line.includes("checked BONK")));
});

test("the watch daemon honours a configured price-move threshold", async () => {
  const config = await tempConfig();
  const fixtures = await loadFixture("bonk");
  const { watchTick } = await import("../src/watch.ts");
  const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const state = {
    tokens: {
      [mint]: { lastRunId: "older", bucket: "LOW" as const, score: 92, priceUsd: 0.0000022, mintAuthority: "revoked", checkedAt: "2026-12-03T04:00:00Z" },
    },
  };
  const lines: string[] = [];
  await watchTick(config, ["BONK"], state, (line) => lines.push(line), { fixtures, now: () => NOW, priceMovePct: 1 });
  assert.ok(lines.some((line) => line.includes("price moved")), `expected a price-move alert with a 1% threshold, got ${JSON.stringify(lines)}`);

  const quiet = { tokens: { ...state.tokens } };
  const quietLines: string[] = [];
  await watchTick(config, ["BONK"], quiet, (line) => quietLines.push(line), { fixtures, now: () => NOW, priceMovePct: 25 });
  assert.equal(quietLines.some((line) => line.includes("price moved")), false, "a 5% move must not alert at a 25% threshold");
});

test("a throttled identity lookup on a mint degrades to an onchain-only memo", async () => {
  const config = await tempConfig();
  const fixtures = await loadFixture("bonk");
  const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const contractUrl = "https://api.coingecko.com/api/v3/coins/solana/contract/" + mint +
    "?localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false";
  fixtures[contractUrl] = { status: 429, body: { error: "rate limited" } };
  const bundle = await runCheck(mint, config, { fixtures, now: () => NOW });
  assert.equal(bundle.record.identity.mint, mint);
  assert.equal(bundle.record.grounding.untraced, 0);
  assert.ok(
    bundle.record.unverified.some((item) => item.title === "Coingecko market data"),
    `expected a named unverified item, got ${JSON.stringify(bundle.record.unverified.map((item) => item.title))}`,
  );
  const rendered = renderMemo(bundle.record.sections, factsFromRecord(bundle.record));
  assert.doesNotMatch(rendered.text, /no Coingecko coin matches/);
  const listing = bundle.record.checks.find((check) => check.id === "coingecko_listing");
  assert.equal(listing?.status, "skipped", "a throttled identity lookup leaves the listing unverified, not unlisted");
  assert.doesNotMatch(rendered.text, /not in Coingecko's spot coin list|does not index this mint/);
  assert.match(rendered.text, /whether it lists the token is not verified/i);
});

test("an unlisted mint gets an onchain-only memo and no false supply failure", async () => {
  const config = await tempConfig();
  const fixtures = await loadFixture("unlisted");
  const mint = "5yGrE5r6L5Kvkb6E1PixbSrnpKVnAAW8Y1UPC7xbLix";
  const bundle = await runCheck(mint, config, { fixtures, now: () => NOW });
  assert.equal(bundle.record.identity.listed, false);
  assert.equal(bundle.record.grounding.untraced, 0);
  const supply = bundle.record.checks.find((check) => check.id === "supply_reconciliation");
  assert.equal(supply?.status, "skipped", "a zero reported supply must not become a failed reconciliation");
  assert.equal(bundle.record.facts.some((fact) => fact.key === "rpc.supply_delta"), false);
  assert.ok(bundle.record.unverified.some((item) => item.title === "Supply reconciliation"));
  assert.notEqual(bundle.record.verdict.bucket, "SEVERE");
});

test("an unparseable Coingecko coin record becomes not verified, not a crash", async () => {
  const config = await tempConfig();
  const fixtures = await loadFixture("bonk");
  const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const contractUrl = "https://api.coingecko.com/api/v3/coins/solana/contract/" + mint +
    "?localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false";
  fixtures[contractUrl] = { status: 200, body: { unexpected: true } };
  const bundle = await runCheck(mint, config, { fixtures, now: () => NOW });
  assert.equal(bundle.record.identity.listed, null);
  assert.equal(bundle.record.grounding.untraced, 0);
  const rendered = renderMemo(bundle.record.sections, factsFromRecord(bundle.record));
  assert.doesNotMatch(rendered.text, /toUpperCase|TypeError|undefined/);
  assert.match(rendered.text, /not verified/i);
});

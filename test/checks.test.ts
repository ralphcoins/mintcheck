import test from "node:test";
import assert from "node:assert/strict";
import { buildChecks } from "../src/checks.ts";
import { FactStore } from "../src/facts.ts";
import type { AnalysisContext } from "../src/analyze.ts";

function baseContext(overrides: Partial<AnalysisContext>): AnalysisContext {
  const facts = new FactStore();
  facts.add({ key: "token.name", label: "Token name", raw: "Test", display: "Test", source: { requests: ["req_0001"], path: "name" }, provider: "coingecko" });
  facts.add({ key: "token.symbol", label: "Ticker", raw: "TST", display: "TST", source: { requests: ["req_0001"], path: "symbol" }, provider: "coingecko" });
  facts.add({ key: "token.coingecko_id", label: "Coingecko id", raw: "test", display: "test", source: { requests: ["req_0001"], path: "id" }, provider: "coingecko" });
  facts.add({ key: "token.mint", label: "Mint", raw: "mint", display: "mint", source: { requests: ["req_0001"], path: "platforms.solana" }, provider: "coingecko" });
  return {
    identity: { input: "TST", kind: "ticker", coingeckoId: "test", name: "Test", symbol: "TST", mint: "mint", listed: true },
    facts,
    coingecko: null,
    geckoTerminal: null,
    onchain: null,
    comparables: null,
    collisions: null,
    unverified: [],
    nowMs: Date.parse("2026-12-03T00:00:00Z"),
    ...overrides,
  };
}

test("a live mint authority fails a high-severity check", () => {
  const ctx = baseContext({
    onchain: {
      program: "SPL Token",
      mintAuthority: "9xQeWvG816bUx9EPf2rPZ1nLq3rM3hV5x8kR2yF7mQk",
      freezeAuthority: null,
      decimals: 6,
      supplyUi: 1000,
      extensions: [],
      top10SharePct: null,
      holderSample: 0,
    },
  });
  ctx.facts.add({ key: "rpc.mint_authority", label: "Mint authority", raw: "9xQe", display: "9xQe", source: { requests: ["req_0002"], path: "result.value" }, provider: "solana-rpc" });
  ctx.facts.add({ key: "rpc.freeze_authority", label: "Freeze authority", raw: null, display: "revoked", source: { requests: ["req_0002"], path: "result.value" }, provider: "solana-rpc" });
  ctx.facts.add({ key: "rpc.program", label: "Program", raw: "Tokenkeg", display: "SPL Token", source: { requests: ["req_0002"], path: "result.value" }, provider: "solana-rpc" });
  ctx.facts.add({ key: "rpc.supply", label: "Supply", raw: 1000, display: "1K", source: { requests: ["req_0002"], path: "result.value" }, provider: "solana-rpc" });
  const checks = buildChecks(ctx);
  const mint = checks.find((check) => check.id === "mint_authority");
  assert.equal(mint?.status, "fail");
  assert.equal(mint?.severity, "high");
  const supply = checks.find((check) => check.id === "supply_reconciliation");
  assert.equal(supply?.status, "skipped");
});

test("a missing source produces skipped checks, never a passing guess", () => {
  const ctx = baseContext({});
  const checks = buildChecks(ctx);
  const liquidity = checks.find((check) => check.id === "liquidity_depth");
  const onchain = checks.find((check) => check.id === "freeze_authority");
  assert.equal(liquidity?.status, "skipped");
  assert.equal(onchain?.status, "skipped");
  assert.equal(checks.some((check) => check.status === "pass" && check.id === "liquidity_depth"), false);
});

test("a privileged Token-2022 extension fails the program check", () => {
  const ctx = baseContext({
    onchain: {
      program: "Token-2022",
      mintAuthority: null,
      freezeAuthority: null,
      decimals: 6,
      supplyUi: 1000,
      extensions: ["permanentDelegate"],
      top10SharePct: null,
      holderSample: 0,
    },
  });
  ctx.facts.add({ key: "rpc.mint_authority", label: "Mint authority", raw: null, display: "revoked", source: { requests: ["req_0002"], path: "x" }, provider: "solana-rpc" });
  ctx.facts.add({ key: "rpc.freeze_authority", label: "Freeze authority", raw: null, display: "revoked", source: { requests: ["req_0002"], path: "x" }, provider: "solana-rpc" });
  ctx.facts.add({ key: "rpc.program", label: "Program", raw: "Tokenz", display: "Token-2022 (Tokenz...)", source: { requests: ["req_0002"], path: "x" }, provider: "solana-rpc" });
  ctx.facts.add({ key: "rpc.extensions", label: "Extensions", raw: "permanentDelegate", display: "permanentDelegate", source: { requests: ["req_0002"], path: "x" }, provider: "solana-rpc" });
  const checks = buildChecks(ctx);
  const program = checks.find((check) => check.id === "token_program");
  assert.equal(program?.status, "fail");
});

test("an unlisted token warns about the missing Coingecko listing", () => {
  const ctx = baseContext({ identity: { input: "mint", kind: "solana-mint", coingeckoId: null, name: "X", symbol: "X", mint: "mint", listed: false } });
  ctx.facts = new FactStore();
  const checks = buildChecks(ctx);
  const listing = checks.find((check) => check.id === "coingecko_listing");
  assert.equal(listing?.status, "warn");
});

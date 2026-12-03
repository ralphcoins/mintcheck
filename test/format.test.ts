import test from "node:test";
import assert from "node:assert/strict";
import { fmtPct, fmtShare, fmtUsd, fmtUsdCompact, fmtCompactNumber, fmtAge } from "../src/format.ts";

test("prices keep useful precision without exponents", () => {
  assert.equal(fmtUsd(71.1), "$71.10");
  assert.equal(fmtUsd(0.0000021327), "$0.0000021327");
  assert.equal(fmtUsd(0), "$0.00");
  assert.equal(fmtUsd(null), "n/a");
});

test("compact dollars scale by unit", () => {
  assert.equal(fmtUsdCompact(187_900_000), "$187.9M");
  assert.equal(fmtUsdCompact(1_412_000), "$1.41M");
  assert.equal(fmtUsdCompact(950), "$950.00");
});

test("a tiny but non-zero change never renders as zero", () => {
  assert.equal(fmtPct(-0.0000139, 3), "-<0.001%");
  assert.equal(fmtPct(0, 2), "0%");
  assert.equal(fmtPct(-12.345), "-12.35%");
});

test("shares carry no sign", () => {
  assert.equal(fmtShare(0.7543), "0.75%");
  assert.equal(fmtShare(0.00001), "<0.01%");
});

test("large supplies compress", () => {
  assert.equal(fmtCompactNumber(87_990_000_000_000), "87.99T");
  assert.equal(fmtCompactNumber(974_100_000), "974.1M");
});

test("age reads from a reference time", () => {
  const now = Date.parse("2026-12-03T05:00:00Z");
  assert.equal(fmtAge("2026-12-03T04:59:30Z", now), "30s ago");
  assert.equal(fmtAge("2026-12-03T04:50:00Z", now), "10 min ago");
  assert.equal(fmtAge(null, now), "not verified");
});

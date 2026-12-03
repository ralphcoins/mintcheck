import test from "node:test";
import assert from "node:assert/strict";
import { validateNarrativeOutput } from "../src/narrative.ts";
import { FactStore } from "../src/facts.ts";

function store(): FactStore {
  const facts = new FactStore();
  facts.add({ key: "price", label: "Price", raw: 1, display: "$1.00", source: { requests: ["req_0001"], path: "p" }, provider: "coingecko" });
  facts.add({ key: "reserve", label: "Reserves", raw: 2, display: "$2.00M", source: { requests: ["req_0002"], path: "r" }, provider: "geckoterminal" });
  return facts;
}

test("model prose with a typed number is rejected", () => {
  const result = validateNarrativeOutput("The price is $1.00 and reserves are 4% of supply.", store());
  assert.equal(result.ok, false);
  assert.match(result.reason ?? "", /literal digit/);
});

test("model prose with an unknown fact token is rejected", () => {
  const result = validateNarrativeOutput("Price {{f1}} versus reserves {{f9}}.", store());
  assert.equal(result.ok, false);
  assert.match(result.reason ?? "", /unknown fact token/);
});

test("model prose with too few citations is rejected", () => {
  const result = validateNarrativeOutput("The token looks fine.", store());
  assert.equal(result.ok, false);
  assert.match(result.reason ?? "", /fewer than two/);
});

test("model prose built only from fact tokens is accepted and split into segments", () => {
  const result = validateNarrativeOutput("Price {{f1}} sits against reserves {{f2}}.", store());
  assert.equal(result.ok, true);
  const tokens = result.segs.filter((seg) => typeof seg === "object");
  assert.equal(tokens.length, 2);
  assert.equal(result.segs[0], "Price ");
});

test("empty output is rejected", () => {
  const result = validateNarrativeOutput("   ", store());
  assert.equal(result.ok, false);
});

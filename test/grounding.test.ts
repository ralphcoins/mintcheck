import test from "node:test";
import assert from "node:assert/strict";
import { FactStore } from "../src/facts.ts";
import {
  GroundingError,
  assertDigitFree,
  renderSegment,
  startBuffer,
  finishBuffer,
  validateGrounding,
} from "../src/grounding.ts";

function priceStore(): FactStore {
  const facts = new FactStore();
  facts.add({
    key: "price",
    label: "Price",
    raw: 71.1,
    display: "$71.10",
    source: { requests: ["req_0001"], path: "market_data.current_price.usd" },
    provider: "coingecko",
  });
  return facts;
}

test("a literal number typed into memo text is refused", () => {
  const facts = priceStore();
  assert.throws(
    () => renderSegment(["the price is $71.10"], facts, startBuffer()),
    (error: unknown) => error instanceof GroundingError && /literal text/.test(error.message),
  );
});

test("a label or heading with a digit is refused", () => {
  assert.throws(() => assertDigitFree("Top 10 holders", "label"), GroundingError);
  assert.throws(() => assertDigitFree("24h volume", "heading"), GroundingError);
  assert.doesNotThrow(() => assertDigitFree("Day volume", "heading"));
});

test("a fact token renders its value and records a span", () => {
  const facts = priceStore();
  const buffer = startBuffer();
  renderSegment(["Price: ", { fact: "f1" }], facts, buffer);
  assert.equal(buffer.text, "Price: $71.10");
  assert.equal(buffer.spans.length, 1);
  assert.deepEqual(buffer.spans[0], { start: 7, end: 13, fact: "f1" });
  const rendered = finishBuffer(buffer);
  const validation = validateGrounding(rendered.text, rendered.spans);
  assert.equal(validation.ok, true);
  assert.equal(validation.figures, 1);
  assert.equal(validation.traced, 1);
});

test("an unknown fact token is refused instead of rendering a placeholder", () => {
  const facts = priceStore();
  assert.throws(() => renderSegment([{ fact: "f99" }], facts, startBuffer()), GroundingError);
});

test("the validator finds a number that no fact covers", () => {
  const result = validateGrounding("Price grew 12% while the pool lost $4,000", []);
  assert.equal(result.ok, false);
  assert.equal(result.untraced.length, 2, "a percentage and a comma-grouped dollar amount are two figures");
  assert.equal(result.traced, 0);
});

test("the validator does not count digits inside a fact span as untraced", () => {
  const facts = priceStore();
  const buffer = startBuffer();
  renderSegment(["Price: ", { fact: "f1" }, " and that is all."], facts, buffer);
  const rendered = finishBuffer(buffer);
  const result = validateGrounding(rendered.text, rendered.spans);
  assert.equal(result.ok, true);
  assert.equal(result.untraced.length, 0);
});

test("a mixed memo with one ungrounded figure fails as a whole", () => {
  const facts = priceStore();
  const buffer = startBuffer();
  renderSegment(["Price: ", { fact: "f1" }], facts, buffer);
  const rendered = finishBuffer(buffer);
  const doctored = rendered.text + " with 3 pools";
  const result = validateGrounding(doctored, rendered.spans);
  assert.equal(result.ok, false);
  assert.equal(result.untraced[0].context.includes("3 pools"), true);
});

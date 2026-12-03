# The Coingecko Analyst key: what changes, and what is unverified

MintCheck was built and every run in this repository was made on **Coingecko's public API tier**, without a key. The hackathon's complimentary Analyst key had not been issued while the project was built, so nothing here claims a capability that was not exercised.

This page is the honest boundary: what the key would add, what would change in the code, and what remains unverified until someone runs it with a key.

## What the key changes today

Setting `COINGECKO_API_KEY` moves requests from `https://api.coingecko.com/api/v3` to `https://pro-api.coingecko.com/api/v3` and sends the key in the `x-cg-pro-api-key` header. `COINGECKO_PLAN=demo` switches to the demo header on the public host instead. `COINGECKO_BASE_URL` overrides the host entirely.

Immediate effects, no code change:

- Coingecko calls are spaced 0.3 seconds apart instead of 4 (`COINGECKO_MIN_INTERVAL_MS`), so the wait between requests stops dominating a run and the wall-clock time falls to the onchain and GeckoTerminal calls. The stored public-tier runs measured 34 to 45 seconds.
- Far fewer 429s. The public tier rate-limits per IP and a burst of runs will hit it; MintCheck waits out the per-minute window (20 s then 40 s) before it degrades, and a mint it still cannot identify becomes an onchain-only memo.

**Verified:** the plan detection, header selection and base URL logic are covered by `loadConfig` and used on every run. **Unverified:** an actual keyed run, because no key existed during the build. That path has not been exercised end to end.

## What the key would add, and is not built

These are the capabilities that would make the memo materially stronger. None of them is implemented; there is no dead code or half-path for them in the repository.

1. **Coingecko's own holder index as a third source.** Holder count and top-ten concentration already come from GeckoTerminal's public `/networks/solana/tokens/{mint}/info` endpoint, keyless, on every run, alongside `getTokenLargestAccounts` when the RPC allows it. Coingecko's Pro onchain token-info would add an independent holder index to cross-check those two against.
2. **Coingecko's own security flags.** Authority status is read directly from the Solana mint account and cross-checked against GeckoTerminal's `mint_authority` and `freeze_authority` fields; a Pro flag set would be a third opinion on the same question, not new information.
3. **Megafilter / new-pool screening.** The Analyst plan includes the onchain megafilter, which would let the watch daemon screen new Solana pools instead of a fixed watchlist. That is a different product shape (discovery rather than verification) and is deliberately out of scope here.
4. **WebSocket streaming.** Not part of hackathon access at all, and not used.

## What stays unverified regardless

- Whether an Analyst-keyed run produces identical memos: it should, since the endpoints are the same, but the JSON shapes of Pro responses are read through the same typed adapters and have not been exercised against a live key.
- Regional eligibility for the API terms, which is the entrant's question, not the code's.

## How to check it yourself

```bash
COINGECKO_API_KEY=... npm run check -- BONK
npm run verify -- <the run id the command prints>
```

If a Pro response shape differs from the public one, the run fails loudly at the parse step rather than writing a memo with a wrong figure, because every fact is read through a named JSON path and the grounding validator refuses figures that no request backs. The failure mode is a missing check, not a false number.

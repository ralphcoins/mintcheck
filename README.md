# MintCheck

**Due diligence on any Solana token, where every figure in the memo is traceable to the exact API response that produced it.**

Give MintCheck a ticker or a mint address. It resolves the canonical token through Coingecko, reads the market data, the Solana DEX pools and the mint account onchain, reconciles those sources against each other, and writes a memo with a deterministic risk verdict. Every number in that memo is a citation: click it and you get the request URL, the JSON path, the fetch time and the SHA-256 of the response body. A run whose text contains a figure that is not backed by a response is refused, not published.

![MintCheck memo with citation chips and the evidence sidebar](screenshots/memo.png)

## The problem it solves

Anyone can create a Solana token with any ticker. A ticker search returns the biggest coin with that symbol, and the mint someone sends you in a DM can be a different token entirely. The questions that decide whether a token is worth touching are boring and structural: who can still mint it, who can freeze it, what the token program does on transfer, whether the supply on the chain matches the supply reported by the market, whether there is enough liquidity to exit, and whether the price on the DEX matches the price everyone quotes.

MintCheck answers those questions from live data and shows its work. It is a checklist over data, not investment advice, and it says so in every memo.

## What a memo contains

| Section | What it covers | Source |
| --- | --- | --- |
| Verdict | Risk score, how many checks passed, failed, warned or could not be verified | the checks |
| What this token is | Coingecko id, Solana mint, chains, rank, category, every other coin using the same ticker | Coingecko |
| Market | Price, day and week change, market cap, fully diluted value, volume, supplies, drawdown from all-time high, last update | Coingecko |
| Solana liquidity | Aggregate DEX liquidity, pool count, the deepest pools, DEX vs market price gap | GeckoTerminal |
| Onchain facts | Token program, decimals, mint authority, freeze authority, onchain supply, supply gap; holder count, top-ten share, developer holdings and the security flags | Solana RPC, cross-checked against GeckoTerminal |
| Comparables | Category median market cap and day change, the three nearest peers | Coingecko |
| Checks | Sixteen deterministic checks with pass, warn, fail or *not verified* | all of the above |
| Not verified in this run | Every source or check that failed, with the reason | the run |
| Provenance | Request count, citation guarantee, attribution | the run |

![Dashboard](screenshots/dashboard.png)

## Quickstart

Requirements: **Node 22.18 or newer** (MintCheck uses Node's native TypeScript support and the built-in test runner). Nothing else: running MintCheck has **no npm dependencies at all**. The only dev dependency is Playwright, used by the capture scripts in `scripts/` to take the screenshots and record the demo; `npm install` fetches it and nothing else.

```bash
git clone <this repository> mintcheck
cd mintcheck
node --version          # needs v22.18 or newer
cp .env.example .env    # optional: no key is required to run

# one check, printed to the terminal
npm run check -- BONK

# the app
npm start               # http://localhost:4173

# the tests
npm test
```

`npm run check -- BONK` prints the memo and the grounding summary:

```
run     20261203T060237Z-bonk-DezXAZ
verdict LOW · score 92
ground  122 figures, 122 traced, 0 untraced, 8 requests
stored  data/runs/20261203T060237Z-bonk-DezXAZ
```

A first run on the public tier usually takes 10 to 60 seconds, because MintCheck spaces Coingecko calls four seconds apart to stay inside the rate limit, retries a 429 with backoff, and caches each response for two minutes. The uncached runs stored for this submission measured 9 to 18 seconds; earlier runs under heavier throttling took as long as 45. A second identical run inside the cache window is instant.

Mint or ticker both work:

```bash
npm run check -- 6aPXErchjfESVWejxNu4JWM4xdzCMSwooXtgZDrR4rtR
npm run check -- JUP
```

A token that Coingecko does not list still gets a memo. Market figures then come from GeckoTerminal's onchain data, the Coingecko listing check warns, and the memo says plainly which checks could not run.

### The app

| Route | What it shows |
| --- | --- |
| `/` | Watchlist, recent checks, change-only alerts, sources |
| `/run/:id` | The memo, with a citation chip on every figure and the full fact list beside it |
| `/run/:id/audit` | Every request with URL, status, fetch time, tries and SHA-256; every fact with its JSON path or formula; every check; a re-verify button |
| `/run/:id/evidence/:requestId` | The stored response body, byte for byte |
| `/runs` | Every run, newest first |
| `/how` | How the checks, the grounding and the optional model work |
| `/api` | JSON endpoints: `/api/health`, `/api/runs`, `/api/run/:id`, `/api/verify/:id`, `POST /api/check` |

![Audit trail with hashes and the grounding audit](screenshots/audit.png)

### The watch daemon

```bash
npm run watch -- --cycles 2          # two passes of config/watchlist.json
npm start &                         # or keep the app up; alerts appear on the dashboard
```

`config/watchlist.json` sets the token list, the interval and the price-move threshold. The daemon keeps state in `data/watch-state.json`, writes every run, and appends an alert to `data/alerts.jsonl` **only when something changed**: the verdict bucket moved, a high-severity check started failing, or the price moved past the threshold. A source outage during a pass becomes *not verified* for that pass; it never becomes an alert with an invented number.

## How Coingecko API is used

Coingecko data drives the product, not decorates it. Every run makes these calls:

| Endpoint | Used for |
| --- | --- |
| `GET /search?query=` | resolve a ticker to candidate coins, and count every other coin that uses the same ticker |
| `GET /coins/{id}` | name, symbol, platforms (the Solana mint), categories, rank, and the whole `market_data` block |
| `GET /coins/solana/contract/{address}` | resolve a mint address straight to its coin |
| `GET /coins/categories/list` | map the coin's category names to Coingecko category ids (cached for a day) |
| `GET /coins/markets?category=&order=market_cap_desc` | category comparables: median market cap and day change, nearest peers |

From that data the memo uses price, 24-hour and 7-day change, market cap, fully diluted valuation, volume, circulating, total and max supply, all-time-high drawdown and the last-updated timestamp. Three of the sixteen checks are pure Coingecko: whether the mint is in Coingecko's spot listings at all, how fresh the price is, and how many other coins use the same ticker.

**Rate limits and keys.** Without a key, MintCheck talks to the public tier at `api.coingecko.com`, spaced four seconds apart, with up to four attempts on a 429 and `Retry-After` honoured. Because Coingecko's public window is per minute, a call that is still throttled after that backoff waits 20 seconds and retries once more (40 for the second wait), which is what keeps one throttled token from dropping out of a watch cycle; a mint whose identity still cannot be read degrades to an onchain-only memo instead of failing. With `COINGECKO_API_KEY` set it uses `pro-api.coingecko.com` and the `x-cg-pro-api-key` header (set `COINGECKO_PLAN=demo` for a demo key, or `COINGECKO_BASE_URL` to point anywhere else). The public tier is what every run in this repository used, because the hackathon Analyst key was not issued while it was built. See [docs/ANALYST-KEY.md](docs/ANALYST-KEY.md) for what changes with it and what is therefore **unverified**.

**Attribution.** Coingecko data is attributed wherever it is shown: in the memo footer, on the dashboard, and in each citation's source label, using the wording from Coingecko's attribution guide — *Data provided by Coingecko*, linked to [coingecko.com](https://www.coingecko.com). Onchain pool data is attributed as *On-chain data provided by GeckoTerminal*, linked to [geckoterminal.com](https://www.geckoterminal.com), as the guide requires for onchain data.

## How Solana is used

Solana is read directly, with no wallet, no key and no transaction. Every run issues one or two JSON-RPC calls to a public endpoint (`SOLANA_RPC_URL`, default `https://solana-rpc.publicnode.com`):

1. `getAccountInfo(mint, {encoding: "jsonParsed"})` on the mint address. This returns the token program that owns the mint, the mint authority, the freeze authority, the decimals, the raw supply, and for Token-2022 the list of extensions. Those facts are what the highest-severity checks run on:
   - a live mint authority means unlimited future supply;
   - a live freeze authority means holders can be locked out of selling;
   - a permanent delegate, transfer hook or non-transferable extension means transfers can be moved or blocked outside normal token rules;
   - the onchain supply (adjusted by decimals) is reconciled against GeckoTerminal's Solana-only supply, and only against Coingecko's total supply when that total covers a single chain; comparing one chain's mint with an all-chain total would report a false gap on tokens like USDC, so it is refused and the memo says the two figures are not comparable.
2. `getTokenLargestAccounts(mint)`, a fallback for holder concentration, issued only when GeckoTerminal returned no holder distribution. Several public RPCs block the method and others rate-limit it; when it fails, the check reports *not verified* with the exact error and the memo never shows a concentration figure. It is a fallback because the primary holder source is now GeckoTerminal's public token-info endpoint: holder count, top-ten share, developer holdings, and its own `mint_authority`, `freeze_authority` and honeypot flags, which MintCheck cross-checks against the mint account. A disagreement between the two becomes the `authority_crosscheck` finding.

DEX pool data comes from GeckoTerminal's Solana network API, which is Coingecko's onchain product: the token record gives aggregate liquidity, a Solana-only supply and a 24-hour volume; the pools list gives the deepest pools with their venues and reserves; and the token-info endpoint gives holders, developer holdings and the security flags above. Pools whose reported reserve exceeds twice the token's aggregate liquidity are left out of the table and counted in the memo, because that disagreement is itself a diligence signal. That is how the memo can say the deepest pool price is X% away from the market price, and how liquidity depth becomes a check instead of a paragraph.

Nothing here can move funds. There is no devnet script because there is nothing to deploy: the Solana integration is read-only chain state, which the track's rules explicitly allow.

## How the grounding works

The claim is mechanical, and you can test it.

- Every figure is a **fact**: `{id, label, value, display, provider, source: {requests, path | formula}}`. A fact cannot exist without a request id, a formula, or both.
- The memo is assembled from **fact tokens** (`{{f12}}`), not free text. The renderer substitutes each token and records the character span it occupies.
- The validator then scans the rendered memo for digits. Any digit outside a fact span fails the run, and a failed run is not stored. Section headings and table labels are checked separately and must be digit-free.
- Every response body is stored under `data/runs/<id>/responses/`, and the run records its SHA-256. `npm run verify -- <run id>` recomputes every hash from disk, re-derives each source figure from its recorded JSON path, checks the facts hash, and re-runs the validator on the stored memo. Doctoring a single stored fact makes it fail and names the fact.
- The audit page does the same check live: `?verify=1` shows how many stored responses match their recorded hashes and how many figures are traced.

That is why the untraced count in every stored run is zero: a run with one untraced figure cannot get saved.

```
$ npm test
✔ a literal number typed into memo text is refused
✔ the validator finds a number that no fact covers
✔ a GeckoTerminal outage degrades to not-verified instead of inventing liquidity
✔ a stored run reloads, verifies its hashes and survives tampering detection
✔ an unknown run answers 404 on both the page and the API
✔ a malformed or empty POST body answers 400, never 500
✔ an unlisted mint gets an onchain-only memo and no false supply failure
...
✔ every documented route answers on the runs the repository ships
...
ℹ tests 35
ℹ pass 35
ℹ fail 0
```

Tests worth knowing:

- `test/grounding.test.ts` — a literal number in memo text is refused; an unknown fact token is refused; a doctored memo with one uncited figure fails as a whole; digits inside a fact are not flagged.
- `test/run.test.ts` — a recorded run rebuilds into a grounded memo; storing, reloading and verifying works; flipping one byte in a stored response makes verification fail; a GeckoTerminal 429 degrades every dependent check to *not verified* with no liquidity fact invented; the watch daemon records state.
- `test/checks.test.ts` — a live mint authority fails a high-severity check; a privileged Token-2022 extension fails; a missing source produces *skipped*, never a pass.
- `test/narrative.test.ts` — model prose with a typed number, an unknown token, or fewer than two citations is rejected.

The fixtures in `test/fixtures/bonk.json` are real recorded responses from the run dated 2026-12-03, kept so the test suite is offline and deterministic.

## The optional model

The memo is complete with no model at all: the verdict, the checks and the prose are generated by code from the facts. Set `OPENAI_API_KEY`, `OPENAI_BASE_URL` and `OPENAI_MODEL` to any OpenAI-compatible endpoint and MintCheck adds a short *Analyst summary*. The model is handed a fact table and must write it back with fact tokens. Its output is rejected if it types a digit itself, references a token that does not exist, or cites fewer than two facts. A rejected summary is discarded, the deterministic memo stands, and the rejection is listed under *not verified* so the run still tells the truth about itself.

This keeps the model in the one role where it cannot corrupt the numbers: writing prose around figures it was given.

## Configuration

Every variable is optional. See [.env.example](.env.example).

| Variable | Default | What it does |
| --- | --- | --- |
| `COINGECKO_API_KEY` | empty | keyed Coingecko access; absent means the public tier |
| `COINGECKO_PLAN` | `analyst` when a key is set, else `public` | `demo` sends the key to `api.coingecko.com` with the demo header |
| `COINGECKO_BASE_URL` | plan default | override the API base (a proxy, a mock) |
| `SOLANA_RPC_URL` | `https://solana-rpc.publicnode.com` | read-only RPC endpoint |
| `GECKOTERMINAL_BASE_URL` | `https://api.geckoterminal.com/api/v2` | onchain data base |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` | empty | optional analyst summary |
| `PORT` | `4173` | app port |
| `DATA_DIR` | `data` | runs, cache, watch state |
| `COINGECKO_MIN_INTERVAL_MS`, `GECKOTERMINAL_MIN_INTERVAL_MS`, `SOLANA_MIN_INTERVAL_MS` | 4000 / 2200 / 400 | spacing between calls per source |
| `COINGECKO_THROTTLE_WAIT_MS` | `20000` | how long a 429'd Coingecko call waits before its one retry (then 2× that); `0` disables the wait, which is what the offline tests use |
| `ALERT_WEBHOOK_URL` | empty | POST each watch alert to this URL as JSON |

`.env` is read automatically when present.

## Limits, honestly

- **Holder concentration has two sources and can still be unverified.** GeckoTerminal's public token-info endpoint is read first (holder count, top-ten share, developer holdings); `getTokenLargestAccounts` is the fallback when that endpoint returns no distribution, and public Solana RPCs block or rate-limit it. When both fail, the check reports *not verified* with the exact error and no figure appears. BONK and USDC both resolve on the first source.
- **Coingecko's Pro/onchain endpoints are not used.** The build ran on the public tier. Holder concentration, holder count and a second source's authority and security flags come from GeckoTerminal's public API; no pro-tier code is written or claimed. `docs/ANALYST-KEY.md` states exactly what an Analyst key would add.
- **It reads, it does not trade, and it does not predict.** A low score means the data raised no structural flags, not that the token is safe or will go up.
- **Coverage matters more than the score.** Five unverified checks make a high score weaker, and the memo says that out loud.
- **English, UTC, one token per run.** No batch mode, no database, no auth; it is a single-process agent that stores its work on disk.
- **The public Coingecko tier is slow and sometimes 429s.** A run may need a retry a minute later. A key removes almost all of that.
- **A watch interval below 60 seconds becomes 300.** `config/watchlist.json` is clamped (see `readWatchlist`): anything under a minute is treated as a mistake, because each pass makes about eight upstream requests on a public, per-minute-limited API.
- **The ticker is a hint; the mint is the identity.** A ticker resolves to the highest-ranked Coingecko coin with that symbol. When an impostor outranks the real token, pass the mint.

## Built during the hackathon, with AI

MintCheck was written from scratch on 2026-12-03 for the Long Tail hackathon, in the "AI Agents with Coingecko Data" track, inside the hackathon's 1 to 15 December build window. There is no earlier version and no reused code base; the repository history starts with the first commit of this build.

**AI disclosure:** the project was built by an AI coding agent (Capy, running a DeepSeek model) under the direction of its human author, who set the scope, reviews the result before submitting it and owns the submission. The agent wrote the code, ran the tests and produced the screenshots and the demo video. Where the product uses a language model at runtime it is optional and off by default, and its output is treated as untrusted text that must pass the same grounding validator.

## Credits

MintCheck is MIT licensed and built on public data from three sources, credited wherever they appear: **Coingecko** for coin identity, market figures and category comparables; **GeckoTerminal** (CoinGecko's DEX data API) for Solana pool, liquidity and holder data; and **a public Solana RPC** for the mint account. Screenshots and the demo video are captured with **Playwright**, the one dev dependency, and the demo is edited with **ffmpeg**; both are credited here and in the gate checklist.

## Stored runs

Three runs ship with the repository under `data/runs/`: Bonk, USDC, and a mint Coingecko does not list. They are the runs the screenshots and the demo video show, so `npm start` displays the same memos on a fresh clone, and `npm run verify -- 20261203T060237Z-bonk-DezXAZ` works before you have made a run of your own. Each directory holds `run.json` and the raw responses, byte for byte. `data/cache/`, `data/index.json`, `data/watch-state.json`, `data/alerts.jsonl` and any run the three shipped ones do not name are git-ignored, so a new run adds only ignored paths to a clone.

## The demo

The recording submitted with this entry is a 2:05 screen capture of the app over three stored runs (Bonk, USDC, and a mint Coingecko does not list), captioned on every scene and silent by design. It is not committed to the repository. `scripts/record-demo.mjs` starts the app in-process, records the same scenes, closes the server and exits, so nothing is left listening; `npm install` fetches the Playwright it needs.

## Repository layout

```
bin/
  mintcheck.mjs     plain-JS entry: the Node version is checked before any TypeScript loads
  test.mjs          the same guard around the test runner
src/
  analyze.ts        one run: resolve, gather, reconcile, judge, write
  sources/          Coingecko, GeckoTerminal, Solana RPC adapters
  http.ts           retries, backoff, rate limiting, caching, the evidence ledger
  checks.ts         the sixteen checks and their policy thresholds
  memo.ts           memo sections built from fact tokens
  grounding.ts      the token renderer and the digit validator
  narrative.ts      optional model summary and its validator
  store.ts          runs, responses, index, watch state, verification
  watch.ts          the daemon and its change detection
  server.ts pages.ts ui/   the web app (no framework, no build step)
test/               node:test suites and recorded fixtures
docs/               analyst-key notes
scripts/            dev-only screenshot, UI check and demo-recording scripts (need npm install)
```

## License

MIT. See [LICENSE](LICENSE).

import type { Config } from "./config.ts";
import { HttpClient, SourceError, sha256 } from "./http.ts";
import { FactStore } from "./facts.ts";
import { CoingeckoSource } from "./sources/coingecko.ts";
import type { CoinDetail, CoinSearchHit } from "./sources/coingecko.ts";
import { GeckoTerminalSource } from "./sources/geckoterminal.ts";
import type { GtPool, GtTokenInfoAttributes } from "./sources/geckoterminal.ts";
import { SolanaSource, extensionNames, programLabel } from "./sources/solana.ts";
import { fmtCompactNumber, fmtNumber, fmtPct, fmtShare, fmtUsd, fmtUsdCompact } from "./format.ts";
import { buildChecks } from "./checks.ts";
import { buildSections, renderMemo } from "./memo.ts";
import { validateGrounding } from "./grounding.ts";
import type {
  CheckResult,
  Fact,
  Provider,
  RunBundle,
  RunRecord,
  Section,
  TokenIdentity,
  UnverifiedItem,
  Verdict,
} from "./types.ts";
import { composeNarrative } from "./narrative.ts";

function isCoinDetail(value: unknown): value is CoinDetail {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<CoinDetail>;
  return typeof record.id === "string" && typeof record.name === "string" && typeof record.symbol === "string" &&
    typeof record.platforms === "object" && record.platforms !== null;
}

function isRateLimit(error: unknown): boolean {
  return error instanceof SourceError && error.meta?.status === 429;
}

export function explainError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("429")) {
    return `${message} — Coingecko throttled the public tier for this client. Wait a minute and retry, or set COINGECKO_API_KEY for higher limits (see docs/ANALYST-KEY.md).`;
  }
  if (message.includes("no fixture recorded")) {
    return `${message} — the test fixtures are recordings; add the URL to test/fixtures or run live.`;
  }
  if (message.includes("grounding validation failed")) {
    return `${message} — the agent refused to publish a memo with a figure it cannot trace. This is the intended failure mode; please report the token.`;
  }
  return message;
}

export class UnsupportedToken extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedToken";
  }
}

export interface PoolSummary {
  name: string;
  dex: string;
  address: string;
  sourceIndex: number;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  priceUsd: number | null;
}

export interface ComparablePeer {
  name: string;
  symbol: string;
  marketCap: number | null;
  change24h: number | null;
}

export interface AnalysisContext {
  identity: TokenIdentity;
  facts: FactStore;
  coingecko: {
    id: string;
    name: string;
    symbol: string;
    priceUsd: number | null;
    change24h: number | null;
    change7d: number | null;
    marketCap: number | null;
    fdv: number | null;
    volume24h: number | null;
    circulatingSupply: number | null;
    totalSupply: number | null;
    maxSupply: number | null;
    athChange: number | null;
    lastUpdated: string | null;
    categories: string[];
    chains: string[];
    rank: number | null;
  } | null;
  geckoTerminal: {
    name: string | null;
    symbol: string | null;
    priceUsd: number | null;
    reserveUsd: number | null;
    volume24h: number | null;
    marketCap: number | null;
    fdv: number | null;
    poolCount: number;
    pools: PoolSummary[];
    topDex: string | null;
    solanaSupply: number | null;
    holdersCount: number | null;
    top10SharePct: number | null;
    developerHoldingPct: number | null;
    gtScore: number | null;
    mintAuthorityFlag: string | null;
    freezeAuthorityFlag: string | null;
    honeypot: string | null;
    excludedPools: number;
  } | null;
  onchain: {
    program: string | null;
    mintAuthority: string | null | undefined;
    freezeAuthority: string | null | undefined;
    decimals: number | null;
    supplyUi: number | null;
    extensions: string[];
    top10SharePct: number | null;
    holderSample: number;
  } | null;
  comparables: {
    category: string;
    sample: number;
    medianMarketCap: number | null;
    medianChange: number | null;
    position: number | null;
    peers: ComparablePeer[];
  } | null;
  collisions: { symbol: string; count: number } | null;
  unverified: UnverifiedItem[];
  nowMs: number;
}

export interface RunOptions {
  now?: () => number;
  fixtures?: Record<string, { status: number; body: unknown; fetchedAt?: string }> | null;
}

const SOLANA_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function runCheck(input: string, config: Config, options: RunOptions = {}): Promise<RunBundle> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const http = new HttpClient({
    cacheDir: options.fixtures ? null : `${config.dataDir}/cache`,
    minIntervalMs: options.fixtures ? {} : config.minIntervalMs,
    cacheTtlMs: config.cacheTtlMs,
    fixtures: options.fixtures ?? null,
    now,
  });
  const facts = new FactStore();
  const cg = new CoingeckoSource(http, config);
  const gt = new GeckoTerminalSource(http, config);
  const sol = new SolanaSource(http, config);
  const unverified: UnverifiedItem[] = [];

  const degradedIdentity: { title: string; reason: string }[] = [];
  const { identity, detail, detailRequestId, searchCache } = await resolve(input, cg, facts, degradedIdentity);
  const coingecko = detail && detailRequestId ? collectCoingecko(detail, detailRequestId, facts) : null;
  const geckoTerminal = await collectGeckoTerminal(identity.mint, gt, facts, unverified);
  if (!identity.name && geckoTerminal?.name) identity.name = geckoTerminal.name;
  if (!identity.symbol && geckoTerminal?.symbol) identity.symbol = geckoTerminal.symbol.toUpperCase();
  for (const note of degradedIdentity) {
    unverified.push({ title: note.title, reason: note.reason, requests: [] });
  }
  if (!identity.name && !identity.symbol) {
    throw new UnsupportedToken(`no Coingecko coin and no GeckoTerminal token match ${identity.mint}, so nothing can be verified for it`);
  }
  if (identity.listed === false) {
    unverified.push({
      title: "Coingecko spot listing",
      reason: "this mint is not in Coingecko's spot coin list, so market cap rank and category comparables are unavailable; market figures come from GeckoTerminal onchain data",
      requests: [],
    });
  }
  const onchain = await collectOnchain(identity.mint, sol, facts, unverified, {
    gtSolana: geckoTerminal?.solanaSupply ?? null,
    cgTotal: coingecko?.totalSupply ?? null,
    chains: coingecko?.chains.length ?? 1,
    gtTop10: geckoTerminal?.top10SharePct ?? null,
  });
  const comparables = await collectComparables(detail, detailRequestId, facts, cg, unverified);
  const collisions = await collectCollisions(identity, cg, facts, searchCache);

  const ctx: AnalysisContext = {
    identity,
    facts,
    coingecko,
    geckoTerminal,
    onchain,
    comparables,
    collisions,
    unverified,
    nowMs: now(),
  };

  addIdentityFacts(ctx, detail, detailRequestId);
  const id = runId(startedAt, identity.symbol || "token", identity.mint);
  facts.add({
    key: "identity.input",
    label: "Input token",
    raw: identity.input,
    display: identity.input,
    source: { requests: [], formula: "the token identifier given on the command line or in the form" },
    provider: "derived",
  });
  facts.add({
    key: "run.id",
    label: "Run id",
    raw: id,
    display: id,
    source: { requests: [], formula: "run identifier generated at start" },
    provider: "derived",
  });

  addPoolFacts(ctx);
  addDerivedFacts(ctx);

  const checks = buildChecks(ctx);
  const verdict = computeVerdict(checks, facts);

  const narrative = await composeNarrative(ctx, checks, verdict, config, facts, options.fixtures ?? null);
  if (narrative.rejected) {
    unverified.push({
      title: "Model-written summary",
      reason: `the model output was rejected by the grounding validator (${narrative.reason ?? "ungrounded number"}), so the deterministic summary stands`,
      requests: [],
    });
  }
  unverified.forEach((item, index) => {
    facts.add({
      key: `note.${index}`,
      label: "Not verified reason",
      raw: item.reason,
      display: item.reason,
      source: { requests: item.requests, formula: item.requests.length > 0 ? "error returned by the cited request" : "run note recorded by the agent" },
      provider: "derived",
    });
  });

  facts.add({
    key: "run.requests",
    label: "HTTP requests in this run",
    raw: http.requests.length,
    display: String(http.requests.length),
    source: { requests: [], formula: "count of requests recorded in this run" },
    provider: "derived",
  });
  facts.add({
    key: "run.untraced",
    label: "Untraced figures",
    raw: 0,
    display: "0",
    source: { requests: [], formula: "count of figures the grounding validator could not trace to a fact; a run with any untraced figure is refused, so a published memo always reports zero" },
    provider: "derived",
  });

  const sections = withNarrative(buildSections(ctx, checks, verdict), narrative, facts);
  const rendered = renderMemo(sections, facts);
  const validation = validateGrounding(rendered.text, rendered.spans);
  if (!validation.ok) {
    const list = validation.untraced.map((item) => `"${item.context}"`).join("; ");
    throw new Error(`grounding validation failed: ${validation.untraced.length} untraced figure(s): ${list}`);
  }

  const requests = http.requests;
  const sources = summarizeSources(requests);
  const durationMs = now() - startedAt;
  const factsHash = sha256(JSON.stringify(facts.all()));

  const record: RunRecord = {
    id,
    createdAt: new Date(startedAt).toISOString(),
    durationMs,
    identity,
    verdict,
    facts: facts.all(),
    checks,
    sections,
    requests: requests.map((request) => ({
      id: request.id,
      provider: request.provider,
      method: request.method,
      url: request.url,
      status: request.status,
      ok: request.ok,
      fetchedAt: request.fetchedAt,
      durationMs: request.durationMs,
      sha256: request.sha256,
      bytes: request.bytes,
      attempts: request.attempts,
      fromCache: request.fromCache,
      error: request.error,
    })),
    unverified,
    factsHash,
    grounding: {
      figures: validation.figures,
      traced: validation.traced,
      untraced: validation.untraced.length,
      ok: validation.ok,
    },
    narrative: {
      used: narrative.used,
      model: narrative.model,
      rejected: narrative.rejected,
      reason: narrative.reason,
    },
    sources,
    mode: options.fixtures ? "fixture" : "live",
  };
  const responses = Object.fromEntries(requests.map((request) => [request.id, request]));
  return { record, responses };
}

function withNarrative(
  sections: Section[],
  narrative: { used: boolean; sections: Section[] },
  facts: FactStore,
): Section[] {
  if (!narrative.used || narrative.sections.length === 0) return sections;
  const rendered = renderMemo(narrative.sections, facts);
  const validation = validateGrounding(rendered.text, rendered.spans);
  if (!validation.ok) return sections;
  const index = sections.findIndex((section) => section.id === "verdict");
  const insertAt = index >= 0 ? index + 1 : 0;
  return [...sections.slice(0, insertAt), ...narrative.sections, ...sections.slice(insertAt)];
}

function runId(epochMs: number, symbol: string, mint: string): string {
  const stamp = new Date(epochMs).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const slug = (symbol || "token").toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 10) || "token";
  return `${stamp}-${slug}-${mint.slice(0, 6)}`;
}

async function resolve(
  input: string,
  cg: CoingeckoSource,
  facts: FactStore,
  unverifiedDegraded: { title: string; reason: string }[] = [],
): Promise<{
  identity: TokenIdentity;
  detail: CoinDetail | null;
  detailRequestId: string | null;
  searchCache: { requestId: string; hits: CoinSearchHit[] } | null;
}> {
  const trimmed = input.trim();
  if (!trimmed) throw new UnsupportedToken("give a token ticker, coingecko id or Solana mint address");

  if (SOLANA_MINT.test(trimmed)) {
    let fetched: Awaited<ReturnType<CoingeckoSource["coinByMint"]>>;
    try {
      fetched = await cg.coinByMint(trimmed);
    } catch (error) {
      if (isRateLimit(error)) {
        unverifiedDegraded.push({
          title: "Coingecko market data",
          reason: "Coingecko throttled this client during identity lookup, so this memo uses onchain data only; market figures, category comparables and the Coingecko checks are not verified in this run",
        });
        fetched = null;
      } else {
        throw error;
      }
    }
    let detail = fetched?.json ?? null;
    if (detail && !isCoinDetail(detail)) {
      unverifiedDegraded.push({
        title: "Coingecko market data",
        reason: "Coingecko returned a coin record this agent does not understand, so its market figures and the Coingecko checks are not verified in this run; the memo uses onchain data only",
      });
      detail = null;
    }
    const detailRequestId = fetched?.meta.id ?? null;
    return {
      identity: {
        input: trimmed,
        kind: "solana-mint",
        coingeckoId: detail?.id ?? null,
        name: detail?.name ?? "",
        symbol: detail?.symbol?.toUpperCase() ?? "",
        mint: trimmed,
        listed: detail ? true : unverifiedDegraded.length > 0 ? null : false,
      },
      detail,
      detailRequestId,
      searchCache: null,
    };
  }

  const search = await cg.search(trimmed);
  const ticker = trimmed.toUpperCase();
  const hits = search.json?.coins;
  if (!Array.isArray(hits)) {
    throw new UnsupportedToken(
      "Coingecko returned a search response this agent does not understand, so nothing is claimed about whether that coin exists. Try again, or pass the mint address.",
    );
  }
  const exact = hits.filter((hit) => typeof hit?.symbol === "string" && hit.symbol.toUpperCase() === ticker);
  const pool = exact.length > 0 ? exact : hits;
  if (pool.length === 0) {
    throw new UnsupportedToken(`Coingecko lists no coin with the ticker "${trimmed}"; pass a mint address if the token is not indexed`);
  }
  pool.sort((a, b) => rank(a.market_cap_rank) - rank(b.market_cap_rank));
  const chosen = pool[0];
  facts.add({
    key: "search.hits",
    label: "Coingecko search hits",
    raw: hits.length,
    display: String(hits.length),
    source: { requests: [search.meta.id], path: "coins.length", formula: "coins.length" },
    provider: "coingecko",
  });
  const fetched = await cg.coinById(chosen.id);
  if (!fetched) throw new UnsupportedToken(`Coingecko coin ${chosen.id} could not be loaded`);
  const detail = fetched.json;
  if (typeof detail?.name !== "string" || typeof detail?.symbol !== "string" || typeof detail?.platforms !== "object" || detail.platforms === null) {
    throw new UnsupportedToken("Coingecko returned a coin record this agent does not understand, so no memo is written. Try again, or pass the mint address.");
  }
  const mint = detail.platforms?.solana ?? "";
  if (!mint) {
    throw new UnsupportedToken(
      `${detail.name} (${detail.symbol.toUpperCase()}) has no Solana contract in Coingecko, so there is no onchain Solana token to check.`,
    );
  }
  return {
    identity: {
      input: trimmed,
      kind: "ticker",
      coingeckoId: detail.id,
      name: detail.name,
      symbol: detail.symbol.toUpperCase(),
      mint,
      listed: true,
    },
    detail,
    detailRequestId: fetched.meta.id,
    searchCache: { requestId: search.meta.id, hits },
  };
}

function addIdentityFacts(ctx: AnalysisContext, detail: CoinDetail | null, detailRequestId: string | null): void {
  const facts = ctx.facts;
  const gtRequest = facts.has("gt.name") ? facts.must("gt.name").source.requests[0]! : null;
  const nameSource = detail && detailRequestId
    ? { requests: [detailRequestId], path: "name", provider: "coingecko" as const, value: detail.name }
    : gtRequest
      ? { requests: [gtRequest], path: "data.attributes.name", provider: "geckoterminal" as const, value: ctx.identity.name }
      : null;
  if (!nameSource) {
    throw new UnsupportedToken(`no data source knows this mint, so nothing can be verified for it`);
  }
  facts.add({ key: "token.name", label: "Token name", raw: nameSource.value, display: nameSource.value, source: { requests: nameSource.requests, path: nameSource.path }, provider: nameSource.provider });
  facts.add({ key: "token.symbol", label: "Ticker", raw: ctx.identity.symbol, display: ctx.identity.symbol || "unlabelled", source: { requests: nameSource.requests, path: detailRequestId ? "symbol" : "data.attributes.symbol" }, provider: nameSource.provider });
  if (detail && detailRequestId) {
    facts.add({ key: "token.mint", label: "Solana mint", raw: ctx.identity.mint, display: ctx.identity.mint, source: { requests: [detailRequestId], path: "platforms.solana" }, provider: "coingecko" });
    facts.add({ key: "token.coingecko_id", label: "Coingecko id", raw: detail.id, display: detail.id, source: { requests: [detailRequestId], path: "id" }, provider: "coingecko" });
    if (detail.market_cap_rank != null) {
      facts.add({ key: "token.rank", label: "Market cap rank", raw: detail.market_cap_rank, display: fmtCompactNumber(detail.market_cap_rank), source: { requests: [detailRequestId], path: "market_cap_rank" }, provider: "coingecko" });
    }
    const chains = Object.keys(detail.platforms ?? {}).filter(Boolean);
    facts.add({ key: "token.chains", label: "Chains", raw: chains.length, display: String(chains.length), source: { requests: [detailRequestId], path: "platforms", formula: "number of platform keys" }, provider: "coingecko" });
  } else {
    facts.add({ key: "token.mint", label: "Solana mint", raw: ctx.identity.mint, display: ctx.identity.mint, source: { requests: [], formula: "the mint address given as the input" }, provider: "derived" });
  }
}

function rank(value: number | null | undefined): number {
  return value == null ? Number.MAX_SAFE_INTEGER : value;
}

function collectCoingecko(detail: CoinDetail, requestId: string, facts: FactStore): AnalysisContext["coingecko"] {
  const market = detail.market_data ?? {};
  const num = (record: Record<string, number | null | undefined> | undefined): number | null => {
    const value = record?.usd;
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  const add = (
    key: string,
    label: string,
    raw: number | string | null,
    display: string,
    path: string,
    unit?: string,
  ): number | null => {
    if (raw === null) return null;
    facts.add({ key, label, raw, display, source: { requests: [requestId], path }, provider: "coingecko", unit });
    return typeof raw === "number" ? raw : null;
  };

  const priceUsd = add("cg.price", "Price", num(market.current_price), fmtUsd(num(market.current_price)), "market_data.current_price.usd", "usd");
  const change24h = add("cg.change_24h", "Day change", market.price_change_percentage_24h ?? null, fmtPct(market.price_change_percentage_24h ?? null), "market_data.price_change_percentage_24h", "pct");
  const change7d = add("cg.change_7d", "Week change", market.price_change_percentage_7d ?? null, fmtPct(market.price_change_percentage_7d ?? null), "market_data.price_change_percentage_7d", "pct");
  const marketCap = add("cg.market_cap", "Market cap", num(market.market_cap), fmtUsdCompact(num(market.market_cap)), "market_data.market_cap.usd", "usd");
  const fdv = add("cg.fdv", "Fully diluted value", num(market.fully_diluted_valuation), fmtUsdCompact(num(market.fully_diluted_valuation)), "market_data.fully_diluted_valuation.usd", "usd");
  const volume24h = add("cg.volume_24h", "Day volume", num(market.total_volume), fmtUsdCompact(num(market.total_volume)), "market_data.total_volume.usd", "usd");
  const circulatingSupply = add("cg.circulating_supply", "Circulating supply", market.circulating_supply ?? null, fmtCompactNumber(market.circulating_supply ?? null), "market_data.circulating_supply", "tokens");
  const totalSupply = add("cg.total_supply", "Total supply", market.total_supply ?? null, fmtCompactNumber(market.total_supply ?? null), "market_data.total_supply", "tokens");
  const maxSupply = add("cg.max_supply", "Max supply", market.max_supply ?? null, fmtCompactNumber(market.max_supply ?? null), "market_data.max_supply", "tokens");
  const athChange = add("cg.ath_change", "Drawdown from all-time high", num(market.ath_change_percentage), fmtPct(num(market.ath_change_percentage)), "market_data.ath_change_percentage.usd", "pct");

  const lastUpdated = detail.market_data?.last_updated ?? detail.last_updated ?? null;
  const lastUpdatedDisplay = lastUpdated ? lastUpdated.replace("T", " ").replace(/\.\d+Z$/, " UTC").replace(/Z$/, " UTC") : "not verified";
  if (lastUpdated) {
    facts.add({ key: "cg.last_updated", label: "Coingecko last updated", raw: lastUpdated, display: lastUpdatedDisplay, source: { requests: [requestId], path: "market_data.last_updated" }, provider: "coingecko" });
  }

  const categories = (detail.categories ?? []).filter(Boolean);
  const chains = Object.keys(detail.platforms ?? {}).filter(Boolean);

  return {
    id: detail.id,
    name: detail.name,
    symbol: detail.symbol.toUpperCase(),
    priceUsd,
    change24h,
    change7d,
    marketCap,
    fdv,
    volume24h,
    circulatingSupply,
    totalSupply,
    maxSupply,
    athChange,
    lastUpdated,
    categories,
    chains,
    rank: detail.market_cap_rank ?? null,
  };
}

async function collectGeckoTerminal(
  mint: string,
  gt: GeckoTerminalSource,
  facts: FactStore,
  unverified: UnverifiedItem[],
): Promise<AnalysisContext["geckoTerminal"]> {
  let token: Awaited<ReturnType<GeckoTerminalSource["token"]>>;
  try {
    token = await gt.token(mint);
  } catch (error) {
    unverified.push({
      title: "Onchain DEX data",
      reason: explainSourceFailure("GeckoTerminal token request", error),
      requests: [],
    });
    return null;
  }
  if (!token) {
    unverified.push({
      title: "Onchain DEX data",
      reason: "GeckoTerminal has no token record for this mint, so no DEX pools are known",
      requests: [],
    });
    return null;
  }
  const requestId = token.meta.id;
  const attributes = token.json?.data?.attributes;
  if (!attributes || typeof attributes !== "object") {
    unverified.push({
      title: "Onchain DEX data",
      reason: "GeckoTerminal returned a token record this agent does not understand, so no DEX figures are used",
      requests: [requestId],
    });
    return null;
  }
  const asNumber = (value: string | number | null | undefined): number | null => {
    if (value == null) return null;
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const add = (key: string, label: string, raw: number | string | null, display: string, path: string, unit?: string): void => {
    if (raw === null) return;
    facts.add({ key, label, raw, display, source: { requests: [requestId], path }, provider: "geckoterminal", unit });
  };

  add("gt.name", "Onchain token name", attributes.name ?? null, attributes.name ?? "", "data.attributes.name");
  add("gt.symbol", "Onchain ticker", attributes.symbol ?? null, attributes.symbol ?? "", "data.attributes.symbol");
  const priceUsd = asNumber(attributes.price_usd);
  add("gt.price", "DEX price", priceUsd, fmtUsd(priceUsd), "data.attributes.price_usd", "usd");
  const reserveUsd = asNumber(attributes.total_reserve_in_usd);
  add("gt.reserve", "Aggregate DEX reserves", reserveUsd, fmtUsdCompact(reserveUsd), "data.attributes.total_reserve_in_usd", "usd");
  const volume24h = asNumber(attributes.volume_usd?.h24);
  add("gt.volume_24h", "DEX day volume", volume24h, fmtUsdCompact(volume24h), "data.attributes.volume_usd.h24", "usd");
  const marketCap = asNumber(attributes.market_cap_usd);
  add("gt.market_cap", "Onchain market cap", marketCap, fmtUsdCompact(marketCap), "data.attributes.market_cap_usd", "usd");
  const fdv = asNumber(attributes.fdv_usd);
  add("gt.fdv", "Onchain fully diluted value", fdv, fmtUsdCompact(fdv), "data.attributes.fdv_usd", "usd");

  const decimals = typeof attributes.decimals === "number" ? attributes.decimals : null;
  const normalized = asNumber(attributes.normalized_total_supply);
  const rawSupply = asNumber(attributes.total_supply);
  const solanaSupply = normalized ?? (rawSupply !== null && decimals !== null ? rawSupply / 10 ** decimals : null);
  if (solanaSupply !== null && Number.isFinite(solanaSupply) && solanaSupply > 0) {
    facts.add({
      key: "gt.solana_supply",
      label: "Solana supply reported by GeckoTerminal",
      raw: solanaSupply,
      display: fmtCompactNumber(solanaSupply),
      source: { requests: [requestId], path: attributes.normalized_total_supply ? "data.attributes.normalized_total_supply" : "data.attributes.total_supply", formula: attributes.normalized_total_supply ? undefined : "total_supply / 10^decimals" },
      provider: "geckoterminal",
      unit: "tokens",
    });
  }

  let pools: PoolSummary[] = [];
  let excludedPools = 0;
  try {
    const poolsResponse = await gt.pools(mint);
    const data = poolsResponse.json?.data ?? [];
    const all = data.map((pool: GtPool, index: number) => toPoolSummary(pool, index)).filter((pool) => pool.reserveUsd !== null || pool.volume24hUsd !== null);
    if (reserveUsd !== null && reserveUsd > 0) {
      const plausible = all.filter((pool) => pool.reserveUsd === null || pool.reserveUsd <= reserveUsd * 2);
      excludedPools = all.length - plausible.length;
      pools = plausible;
    } else {
      pools = all;
    }
    facts.add({
      key: "gt.pool_count",
      label: "Pools indexed",
      raw: data.length,
      display: String(data.length),
      source: { requests: [poolsResponse.meta.id], path: "data.length", formula: "number of pools returned" },
      provider: "geckoterminal",
    });
    if (excludedPools > 0) {
      facts.add({
        key: "gt.pools_excluded",
        label: "Pools excluded as implausible",
        raw: excludedPools,
        display: String(excludedPools),
        source: { requests: [poolsResponse.meta.id], path: "data[].attributes.reserve_in_usd", formula: "pools whose reported reserves exceed twice the token's aggregate liquidity" },
        provider: "derived",
      });
    }
    const best = [...pools].sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0))[0];
    if (best && best.reserveUsd !== null) {
      facts.add({ key: "gt.top_pool_reserve", label: "Deepest pool reserves", raw: best.reserveUsd, display: fmtUsdCompact(best.reserveUsd), source: { requests: [poolsResponse.meta.id], path: `data[${indexOfPool(data, best.address)}].attributes.reserve_in_usd` }, provider: "geckoterminal", unit: "usd" });
    }
    if (best && best.dex) {
      facts.add({ key: "gt.top_dex", label: "Deepest pool venue", raw: best.dex, display: best.dex, source: { requests: [poolsResponse.meta.id], path: `data[${indexOfPool(data, best.address)}].relationships.dex.data.id` }, provider: "geckoterminal" });
    }
  } catch (error) {
    unverified.push({
      title: "DEX pool detail",
      reason: explainSourceFailure("GeckoTerminal pool request", error),
      requests: [],
    });
  }

  let holdersCount: number | null = null;
  let top10SharePct: number | null = null;
  let developerHoldingPct: number | null = null;
  let gtScore: number | null = null;
  let mintAuthorityFlag: string | null = null;
  let freezeAuthorityFlag: string | null = null;
  let honeypot: string | null = null;
  try {
    const info = await gt.info(mint);
    if (!info) {
      unverified.push({
        title: "Holder and security data",
        reason: "GeckoTerminal returned no token info record for this mint",
        requests: [],
      });
    } else {
      const infoId = info.meta.id;
      const infoAttributes: GtTokenInfoAttributes = info.json?.data?.attributes ?? {};
      const holderCountRaw = infoAttributes.holders?.count;
      if (typeof holderCountRaw === "number" && Number.isFinite(holderCountRaw)) {
        holdersCount = holderCountRaw;
        facts.add({ key: "gt.holders", label: "Holders indexed", raw: holdersCount, display: fmtCompactNumber(holdersCount), source: { requests: [infoId], path: "data.attributes.holders.count" }, provider: "geckoterminal" });
      }
      const top10Raw = asNumber(infoAttributes.holders?.distribution_percentage?.top_10);
      if (top10Raw !== null) {
        top10SharePct = top10Raw;
        facts.add({ key: "gt.top10_share", label: "Top-ten holders' share of supply", raw: top10SharePct, display: fmtShare(top10SharePct), source: { requests: [infoId], path: "data.attributes.holders.distribution_percentage.top_10" }, provider: "geckoterminal", unit: "pct" });
      }
      if (infoAttributes.holders?.last_updated) {
        facts.add({
          key: "gt.holders_updated",
          label: "Holder data last updated",
          raw: infoAttributes.holders.last_updated,
          display: infoAttributes.holders.last_updated.replace("T", " ").replace(/\.\d+Z$/, " UTC").replace(/Z$/, " UTC"),
          source: { requests: [infoId], path: "data.attributes.holders.last_updated" },
          provider: "geckoterminal",
        });
      }
      const devRaw = asNumber(infoAttributes.developer_holding_percentage);
      if (devRaw !== null) {
        developerHoldingPct = devRaw;
        facts.add({ key: "gt.dev_holding", label: "Developer holdings", raw: devRaw, display: fmtShare(devRaw), source: { requests: [infoId], path: "data.attributes.developer_holding_percentage" }, provider: "geckoterminal", unit: "pct" });
      }
      if (typeof infoAttributes.gt_score === "number" && Number.isFinite(infoAttributes.gt_score)) {
        gtScore = infoAttributes.gt_score;
        facts.add({ key: "gt.score", label: "GeckoTerminal token score", raw: gtScore, display: fmtNumber(gtScore), source: { requests: [infoId], path: "data.attributes.gt_score" }, provider: "geckoterminal" });
      }
      if (typeof infoAttributes.mint_authority === "string") {
        mintAuthorityFlag = infoAttributes.mint_authority.toLowerCase();
        facts.add({ key: "gt.mint_authority_flag", label: "Mint authority (GeckoTerminal)", raw: mintAuthorityFlag, display: mintAuthorityFlag, source: { requests: [infoId], path: "data.attributes.mint_authority" }, provider: "geckoterminal" });
      }
      if (typeof infoAttributes.freeze_authority === "string") {
        freezeAuthorityFlag = infoAttributes.freeze_authority.toLowerCase();
        facts.add({ key: "gt.freeze_authority_flag", label: "Freeze authority (GeckoTerminal)", raw: freezeAuthorityFlag, display: freezeAuthorityFlag, source: { requests: [infoId], path: "data.attributes.freeze_authority" }, provider: "geckoterminal" });
      }
      if (typeof infoAttributes.is_honeypot === "string") {
        honeypot = infoAttributes.is_honeypot.toLowerCase();
        facts.add({ key: "gt.honeypot", label: "Honeypot flag (GeckoTerminal)", raw: honeypot, display: honeypot, source: { requests: [infoId], path: "data.attributes.is_honeypot" }, provider: "geckoterminal" });
      }
    }
  } catch (error) {
    unverified.push({
      title: "Holder and security data",
      reason: explainSourceFailure("GeckoTerminal token info request", error),
      requests: [],
    });
  }

  return {
    name: attributes.name ?? null,
    symbol: attributes.symbol ?? null,
    priceUsd,
    reserveUsd,
    volume24h,
    marketCap,
    fdv,
    poolCount: pools.length,
    pools,
    topDex: pools.length > 0 ? [...pools].sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0))[0].dex || null : null,
    solanaSupply,
    holdersCount,
    top10SharePct,
    developerHoldingPct,
    gtScore,
    mintAuthorityFlag,
    freezeAuthorityFlag,
    honeypot,
    excludedPools,
  };
}

function explainSourceFailure(what: string, error: unknown): string {
  if (error instanceof SourceError) {
    if (error.meta?.status === 429) return `${what} was rate-limited (HTTP 429); the figure it would support is not verified in this run`;
    if (error.meta?.status && error.meta.status > 0) return `${what} returned HTTP ${error.meta.status}; the figure it would support is not verified in this run`;
    return `${what} failed (${error.message}); the figure it would support is not verified in this run`;
  }
  return `${what} failed (${error instanceof Error ? error.message : String(error)}); the figure it would support is not verified in this run`;
}

function indexOfPool(pools: GtPool[], address: string): number {
  const index = pools.findIndex((pool) => pool.attributes.address === address);
  return index < 0 ? 0 : index;
}

function toPoolSummary(pool: GtPool, sourceIndex: number): PoolSummary {
  const attributes = pool.attributes;
  const asNumber = (value: string | null | undefined): number | null => {
    if (value == null) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  return {
    name: attributes.name ?? "unknown pool",
    dex: pool.relationships?.dex?.data?.id ?? "",
    address: attributes.address ?? pool.id,
    sourceIndex,
    reserveUsd: asNumber(attributes.reserve_in_usd),
    volume24hUsd: asNumber(attributes.volume_usd?.h24),
    priceUsd: asNumber(attributes.token_price_usd ?? attributes.base_token_price_usd ?? null),
  };
}

async function collectOnchain(
  mint: string,
  sol: SolanaSource,
  facts: FactStore,
  unverified: UnverifiedItem[],
  supply: { gtSolana: number | null; cgTotal: number | null; chains: number; gtTop10: number | null },
): Promise<AnalysisContext["onchain"]> {
  let result: Awaited<ReturnType<SolanaSource["mintAccount"]>>;
  try {
    result = await sol.mintAccount(mint);
  } catch (error) {
    unverified.push({
      title: "Solana mint account",
      reason: explainSourceFailure("Solana RPC request", error),
      requests: [],
    });
    return null;
  }
  const payload = result.json;
  if (!payload || typeof payload !== "object") {
    unverified.push({
      title: "Solana mint account",
      reason: "the Solana RPC returned a body this agent does not understand, so no onchain fact is used",
      requests: [result.meta.id],
    });
    return null;
  }
  if (payload.error) {
    unverified.push({
      title: "Solana mint account",
      reason: `Solana RPC returned an error: ${payload.error.message ?? "unknown error"}`,
      requests: [result.meta.id],
    });
    return null;
  }
  if (!payload.result || typeof payload.result !== "object") {
    unverified.push({
      title: "Solana mint account",
      reason: "the Solana RPC response has no result object, so the mint state is not verified",
      requests: [result.meta.id],
    });
    return null;
  }
  const account = payload.result.value;
  if (!account) {
    unverified.push({
      title: "Solana mint account",
      reason: "the mint account does not exist on Solana mainnet",
      requests: [result.meta.id],
    });
    return null;
  }
  const info = account.data?.parsed?.info;
  if (!info || typeof info !== "object") {
    unverified.push({
      title: "Solana mint account",
      reason: "the account is not a parsed SPL token mint",
      requests: [result.meta.id],
    });
    return null;
  }
  const requestId = result.meta.id;
  const program = programLabel(account.owner);
  facts.add({ key: "rpc.program", label: "Token program", raw: account.owner, display: program, source: { requests: [requestId], path: "result.value.owner" }, provider: "solana-rpc" });
  facts.add({ key: "rpc.program_id", label: "Token program id", raw: account.owner, display: account.owner, source: { requests: [requestId], path: "result.value.owner" }, provider: "solana-rpc" });
  if (typeof info.decimals === "number") {
    facts.add({ key: "rpc.decimals", label: "Mint decimals", raw: info.decimals, display: String(info.decimals), source: { requests: [requestId], path: "result.value.data.parsed.info.decimals" }, provider: "solana-rpc" });
  }
  const mintAuthority = info.mintAuthority ?? null;
  facts.add({ key: "rpc.mint_authority", label: "Mint authority", raw: mintAuthority, display: mintAuthority ?? "revoked", source: { requests: [requestId], path: "result.value.data.parsed.info.mintAuthority" }, provider: "solana-rpc" });
  const freezeAuthority = info.freezeAuthority ?? null;
  facts.add({ key: "rpc.freeze_authority", label: "Freeze authority", raw: freezeAuthority, display: freezeAuthority ?? "revoked", source: { requests: [requestId], path: "result.value.data.parsed.info.freezeAuthority" }, provider: "solana-rpc" });

  const supplyRaw = Number(info.supply);
  const decimals = typeof info.decimals === "number" ? info.decimals : 0;
  const supplyUi = Number.isFinite(supplyRaw) ? supplyRaw / 10 ** decimals : null;
  if (supplyUi !== null) {
    facts.add({ key: "rpc.supply", label: "Onchain supply", raw: supplyUi, display: fmtCompactNumber(supplyUi), source: { requests: [requestId], path: "result.value.data.parsed.info.supply", formula: "supply / 10^decimals" }, provider: "solana-rpc", unit: "tokens" });
  }

  if (supplyUi !== null) {
    const bases: { basis: string; value: number; key: string; label: string }[] = [];
    if (supply.gtSolana !== null && supply.gtSolana > 0 && facts.has("gt.solana_supply")) {
      bases.push({ basis: "GeckoTerminal's Solana supply", value: supply.gtSolana, key: "gt.solana_supply", label: "Solana supply reported by GeckoTerminal" });
    }
    if (bases.length === 0 && supply.chains <= 1 && supply.cgTotal !== null && supply.cgTotal > 0 && facts.has("cg.total_supply")) {
      bases.push({ basis: "Coingecko's total supply, which covers this single chain", value: supply.cgTotal, key: "cg.total_supply", label: "Total supply reported by Coingecko" });
    }
    if (bases.length === 0) {
      const reason = supply.cgTotal !== null && supply.chains > 1
        ? `Coingecko's total supply covers ${supply.chains} chains and no Solana-only supply was returned, so the two figures are not comparable`
        : "no Solana-only or single-chain supply figure was returned, so supply is not comparable in this run";
      unverified.push({ title: "Supply reconciliation", reason, requests: [] });
    } else {
      const base = bases[0];
      const deltaPct = ((supplyUi - base.value) / base.value) * 100;
      facts.add({
        key: "supply.basis",
        label: "Supply comparison basis",
        raw: base.basis,
        display: base.basis,
        source: { requests: facts.must(base.key).source.requests, path: facts.must(base.key).source.path, formula: "the supply figure this run compares the mint against" },
        provider: "derived",
      });
      facts.add({
        key: "rpc.supply_delta",
        label: "Onchain against reported supply",
        raw: deltaPct,
        display: fmtShare(deltaPct, 3),
        source: {
          requests: [...new Set([requestId, ...facts.must(base.key).source.requests])],
          formula: `(onchain supply - ${base.basis}) / ${base.basis}`,
          inputs: [facts.must("rpc.supply").id, facts.must(base.key).id],
        },
        provider: "derived",
        unit: "pct",
      });
    }
  }

  const extensions = extensionNames(info);
  facts.add({
    key: "rpc.extensions",
    label: "Token-2022 extensions",
    raw: extensions.join(", ") || "none",
    display: extensions.length > 0 ? extensions.join(", ") : "none",
    source: extensions.length > 0
      ? { requests: [requestId], path: "result.value.data.parsed.info.extensions" }
      : { requests: [requestId], formula: "absent extensions field means the mint has no Token-2022 hooks" },
    provider: "solana-rpc",
  });

  let top10SharePct: number | null = null;
  let holderSample = 0;
  if (supply.gtTop10 === null) {
    try {
      const largest = await sol.largestAccounts(mint);
      const largestPayload = largest.json;
      if (!largestPayload || typeof largestPayload !== "object" || largestPayload.error) {
        unverified.push({
          title: "Holder concentration",
          reason: `the public RPC did not return largest accounts${largestPayload?.error?.message ? ` (${largestPayload.error.message})` : ""}, and GeckoTerminal returned no holder distribution`,
          requests: [largest.meta.id],
        });
      } else if (largestPayload.result?.value?.length) {
        const accounts = largestPayload.result.value;
        const amounts = accounts.map((entry) => Number(entry.amount)).filter((value) => Number.isFinite(value));
        const sum = amounts.reduce((total, value) => total + value, 0);
        if (supplyRaw > 0 && facts.has("rpc.supply")) {
          top10SharePct = (sum / supplyRaw) * 100;
          holderSample = accounts.length;
          facts.add({
            key: "rpc.top10_share",
            label: "Largest accounts share of supply",
            raw: top10SharePct,
            display: fmtPct(top10SharePct),
            source: { requests: [largest.meta.id, requestId], path: "result.value[].amount", formula: "sum(largest account amounts) / onchain supply", inputs: [facts.must("rpc.supply").id] },
            provider: "derived",
            unit: "pct",
          });
          facts.add({
            key: "rpc.holder_sample",
            label: "Largest accounts sampled",
            raw: holderSample,
            display: String(holderSample),
            source: { requests: [largest.meta.id], path: "result.value.length", formula: "number of largest accounts returned" },
            provider: "solana-rpc",
          });
        }
      }
    } catch (error) {
      unverified.push({ title: "Holder concentration", reason: explainSourceFailure("getTokenLargestAccounts", error), requests: [] });
    }
  }

  return {
    program,
    mintAuthority,
    freezeAuthority,
    decimals,
    supplyUi,
    extensions,
    top10SharePct,
    holderSample,
  };
}

async function collectComparables(
  detail: CoinDetail | null,
  detailRequestId: string | null,
  facts: FactStore,
  cg: CoingeckoSource,
  unverified: UnverifiedItem[],
): Promise<AnalysisContext["comparables"]> {
  if (!detail || !detailRequestId) return null;
  const names = (detail.categories ?? []).filter(Boolean);
  if (names.length === 0) return null;

  let categoryById: Map<string, string>;
  let listRequestId: string;
  try {
    const list = await cg.categoryList();
    listRequestId = list.meta.id;
    categoryById = new Map((list.json ?? []).map((entry) => [entry.name.toLowerCase(), entry.category_id]));
  } catch (error) {
    unverified.push({
      title: "Category comparables",
      reason: error instanceof SourceError ? `the Coingecko category list failed (${error.message})` : String(error),
      requests: [],
    });
    return null;
  }

  const preferred = names.filter((name) => !/ecosystem|platform|layer/i.test(name));
  const ordered = [...preferred, ...names.filter((name) => !preferred.includes(name))];
  const candidates: { name: string; id: string }[] = [];
  for (const name of ordered) {
    const id = categoryById.get(name.toLowerCase());
    if (id && !candidates.some((candidate) => candidate.id === id)) candidates.push({ name, id });
    if (candidates.length >= 2) break;
  }
  if (candidates.length === 0) {
    unverified.push({
      title: "Category comparables",
      reason: `none of this coin's categories (${names.join(", ")}) map to a Coingecko category id`,
      requests: [listRequestId],
    });
    return null;
  }

  for (const candidate of candidates) {
    let rows;
    try {
      rows = await cg.marketsByCategory(candidate.id, 100);
    } catch {
      continue;
    }
    const list = (rows.json ?? []).filter((row) => typeof row.market_cap === "number" && row.market_cap > 0);
    if (list.length < 4) continue;
    const requestId = rows.meta.id;
    const marketCaps = list.map((row) => row.market_cap as number).sort((a, b) => a - b);
    const changes = list
      .map((row) => row.price_change_percentage_24h)
      .filter((value): value is number => typeof value === "number");
    const median = (values: number[]): number | null => {
      if (values.length === 0) return null;
      const middle = Math.floor(values.length / 2);
      return values.length % 2 === 0 ? (values[middle - 1] + values[middle]) / 2 : values[middle];
    };
    const medianMarketCap = median(marketCaps);
    const medianChange = median(changes);
    const position = list.findIndex((row) => row.id === detail.id) + 1;

    const categoryIndex = (detail.categories ?? []).indexOf(candidate.name);
    facts.add({ key: "cmp.category", label: "Category", raw: candidate.name, display: candidate.name, source: { requests: [detailRequestId], path: `categories[${categoryIndex}]` }, provider: "coingecko" });
    facts.add({ key: "cmp.sample", label: "Category sample (largest by market cap)", raw: list.length, display: String(list.length), source: { requests: [requestId], path: "length", formula: "members of the category returned by one markets page, ordered by market cap" }, provider: "derived" });
    facts.add({ key: "cmp.median_mcap", label: "Category median market cap", raw: medianMarketCap, display: fmtUsdCompact(medianMarketCap), source: { requests: [requestId], path: "market_cap", formula: "median of category market caps" }, provider: "derived", unit: "usd" });
    facts.add({ key: "cmp.median_change", label: "Category median day change", raw: medianChange, display: fmtPct(medianChange), source: { requests: [requestId], path: "price_change_percentage_24h", formula: "median of category day changes" }, provider: "derived", unit: "pct" });
    if (position > 0) {
      facts.add({ key: "cmp.position", label: "Position in category by market cap", raw: position, display: String(position), source: { requests: [requestId], path: "index", formula: "1-based index of this coin by market cap" }, provider: "derived" });
    }

    const ourCap = detail.market_data?.market_cap?.usd ?? null;
    const peers = list
      .map((row, index) => ({ row, index }))
      .filter((entry) => entry.row.id !== detail.id)
      .sort((a, b) => Math.abs((a.row.market_cap ?? 0) - (ourCap ?? 0)) - Math.abs((b.row.market_cap ?? 0) - (ourCap ?? 0)))
      .slice(0, 3);

    peers.forEach((entry, peerIndex) => {
      facts.add({ key: `cmp.peer_${peerIndex}_name`, label: "Peer name", raw: entry.row.name, display: entry.row.name, source: { requests: [requestId], path: `[${entry.index}].name` }, provider: "coingecko" });
      if (entry.row.market_cap != null) {
        facts.add({ key: `cmp.peer_${peerIndex}_mcap`, label: "Peer market cap", raw: entry.row.market_cap, display: fmtUsdCompact(entry.row.market_cap), source: { requests: [requestId], path: `[${entry.index}].market_cap` }, provider: "coingecko", unit: "usd" });
      }
      if (entry.row.price_change_percentage_24h != null) {
        facts.add({ key: `cmp.peer_${peerIndex}_change`, label: "Peer day change", raw: entry.row.price_change_percentage_24h, display: fmtPct(entry.row.price_change_percentage_24h), source: { requests: [requestId], path: `[${entry.index}].price_change_percentage_24h` }, provider: "coingecko", unit: "pct" });
      }
    });

    return {
      category: candidate.name,
      sample: list.length,
      medianMarketCap,
      medianChange,
      position: position > 0 ? position : null,
      peers: peers.map((entry) => ({
        name: entry.row.name,
        symbol: entry.row.symbol.toUpperCase(),
        marketCap: entry.row.market_cap ?? null,
        change24h: entry.row.price_change_percentage_24h ?? null,
      })),
    };
  }

  unverified.push({
    title: "Category comparables",
    reason: "no category for this coin returned enough members with a market cap to compare against",
    requests: [listRequestId],
  });
  return null;
}

async function collectCollisions(
  identity: TokenIdentity,
  cg: CoingeckoSource,
  facts: FactStore,
  cached: { requestId: string; hits: CoinSearchHit[] } | null,
): Promise<AnalysisContext["collisions"]> {
  const symbol = identity.symbol;
  let requestId: string;
  let coins: CoinSearchHit[];
  if (cached) {
    requestId = cached.requestId;
    coins = cached.hits;
  } else {
    try {
      const hits = await cg.search(symbol);
      requestId = hits.meta.id;
      coins = hits.json.coins ?? [];
    } catch {
      return null;
    }
  }
  const matches = coins.filter((hit) => hit.symbol?.toUpperCase() === symbol);
  const others = matches.filter((hit) => hit.id !== identity.coingeckoId);
  facts.add({
    key: "identity.symbol_collisions",
    label: "Other Coingecko coins with this ticker",
    raw: others.length,
    display: String(others.length),
    source: { requests: [requestId], path: "coins[].symbol", formula: "coins whose ticker matches, excluding this coin" },
    provider: "coingecko",
  });
  if (others.length > 0) {
    const names = others
      .slice(0, 4)
      .map((hit) => `${hit.name} (${hit.id})`)
      .join(", ");
    facts.add({
      key: "identity.symbol_collision_names",
      label: "Coins sharing the ticker",
      raw: names,
      display: names,
      source: { requests: [requestId], path: "coins[].name" },
      provider: "coingecko",
    });
  }
  return { symbol, count: others.length };
}

function computeVerdict(checks: CheckResult[], facts: FactStore): Verdict {
  let score = 100;
  let failedHigh = 0;
  let failedWarn = 0;
  let warned = 0;
  let passed = 0;
  let skipped = 0;
  const failedIds: string[] = [];
  for (const check of checks) {
    if (check.status === "fail") {
      if (check.severity === "high") {
        score -= 35;
        failedHigh += 1;
      } else if (check.severity === "warn") {
        score -= 15;
        failedWarn += 1;
      } else {
        score -= 5;
      }
      failedIds.push(check.id);
    } else if (check.status === "warn") {
      if (check.severity === "warn") score -= 8;
      else if (check.severity === "high") score -= 10;
      warned += 1;
      failedIds.push(check.id);
    } else if (check.status === "pass") {
      passed += 1;
    } else {
      skipped += 1;
    }
  }
  score = Math.max(0, Math.min(100, score));
  const verified = checks.length - skipped;
  const coverage = checks.length === 0 ? 0 : verified / checks.length;
  const rawScore = score;
  if (coverage < 0.85) {
    score = Math.min(score, 40 + Math.round(60 * coverage));
  }
  const bucket: Verdict["bucket"] = score >= 80 ? "LOW" : score >= 55 ? "CAUTION" : score >= 25 ? "HIGH" : "SEVERE";
  const requestIds = [...new Set(checks.flatMap((check) => check.requests))];
  const checkFacts = [...new Set(checks.flatMap((check) => check.facts))];
  const failing = failedIds.join(", ") || "none";
  const coveragePct = checks.length === 0 ? 0 : (verified / checks.length) * 100;

  facts.add({
    key: "verdict.score",
    label: "Safety score (higher is safer)",
    raw: score,
    display: String(score),
    source: {
      requests: requestIds,
      formula: `100 minus 35 per failed high check, 15 per failed advisory check, 5 per failed informational check, 10 per high-severity warning, 8 per advisory warning (raw ${rawScore}), then capped when coverage is below 85% (${Math.round(coveragePct)}% verified). Failing checks: ${failing}`,
      inputs: checkFacts,
    },
    provider: "derived",
  });
  facts.add({
    key: "verdict.coverage",
    label: "Share of checks verified",
    raw: coveragePct,
    display: fmtShare(coveragePct, 1),
    source: { requests: requestIds, formula: "verified checks / all checks; an unverified check is a gap, not a pass", inputs: checkFacts },
    provider: "derived",
    unit: "pct",
  });
  facts.add({
    key: "verdict.verified",
    label: "Checks verified",
    raw: verified,
    display: String(verified),
    source: { requests: requestIds, formula: "checks with status pass, warn or fail", inputs: checkFacts },
    provider: "derived",
  });
  facts.add({
    key: "verdict.total",
    label: "Checks in this run",
    raw: checks.length,
    display: String(checks.length),
    source: { requests: requestIds, formula: "number of checks the agent ran", inputs: checkFacts },
    provider: "derived",
  });
  facts.add({
    key: "verdict.passed",
    label: "Checks passed",
    raw: passed,
    display: String(passed),
    source: { requests: requestIds, formula: "number of checks with status pass", inputs: checkFacts },
    provider: "derived",
  });
  facts.add({
    key: "verdict.failed",
    label: "Checks failed",
    raw: failedHigh + failedWarn,
    display: String(failedHigh + failedWarn),
    source: { requests: requestIds, formula: "number of checks with status fail", inputs: checkFacts },
    provider: "derived",
  });
  facts.add({
    key: "verdict.warned",
    label: "Checks warned",
    raw: warned,
    display: String(warned),
    source: { requests: requestIds, formula: "number of checks with status warn", inputs: checkFacts },
    provider: "derived",
  });
  facts.add({
    key: "verdict.skipped",
    label: "Checks unverified",
    raw: skipped,
    display: String(skipped),
    source: { requests: requestIds, formula: "number of checks with status skipped", inputs: checkFacts },
    provider: "derived",
  });
  return {
    score,
    bucket,
    facts: [
      "verdict.score",
      "verdict.coverage",
      "verdict.verified",
      "verdict.passed",
      "verdict.failed",
      "verdict.warned",
      "verdict.skipped",
      "verdict.total",
    ],
    failedHigh,
    failedWarn,
    warned,
    passed,
    skipped,
  };
}

function addPoolFacts(ctx: AnalysisContext): void {
  const facts = ctx.facts;
  if (!ctx.geckoTerminal) return;
  const sorted = [...ctx.geckoTerminal.pools]
    .filter((pool) => pool.reserveUsd !== null)
    .sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0))
    .slice(0, 3);
  sorted.forEach((pool, index) => {
    const requestId = facts.must("gt.pool_count").source.requests[0]!;
    facts.add({ key: `pool_${index}_name`, label: "Pool", raw: pool.name, display: pool.name, source: { requests: [requestId], path: `data[${pool.sourceIndex}].attributes.name` }, provider: "geckoterminal" });
    if (pool.dex) {
      facts.add({ key: `pool_${index}_dex`, label: "Venue", raw: pool.dex, display: pool.dex, source: { requests: [requestId], path: `data[${pool.sourceIndex}].relationships.dex.data.id` }, provider: "geckoterminal" });
    }
    if (pool.reserveUsd !== null) {
      facts.add({ key: `pool_${index}_reserve`, label: "Pool reserves", raw: pool.reserveUsd, display: fmtUsdCompact(pool.reserveUsd), source: { requests: [requestId], path: `data[${pool.sourceIndex}].attributes.reserve_in_usd` }, provider: "geckoterminal", unit: "usd" });
    }
    if (pool.volume24hUsd !== null) {
      facts.add({ key: `pool_${index}_volume`, label: "Pool day volume", raw: pool.volume24hUsd, display: fmtUsdCompact(pool.volume24hUsd), source: { requests: [requestId], path: `data[${pool.sourceIndex}].attributes.volume_usd.h24` }, provider: "geckoterminal", unit: "usd" });
    }
    if (pool.priceUsd !== null) {
      facts.add({ key: `pool_${index}_price`, label: "Pool price", raw: pool.priceUsd, display: fmtUsd(pool.priceUsd), source: { requests: [requestId], path: `data[${pool.sourceIndex}].attributes.token_price_usd` }, provider: "geckoterminal", unit: "usd" });
    }
  });
}

function addDerivedFacts(ctx: AnalysisContext): void {
  const facts = ctx.facts;
  const cg = ctx.coingecko;
  const gt = ctx.geckoTerminal;

  const capKey = cg?.marketCap != null
    ? "cg.market_cap"
    : gt?.marketCap != null
      ? "gt.market_cap"
      : gt?.fdv != null
        ? "gt.fdv"
        : null;
  const capValue = capKey ? (facts.must(capKey).raw as number) : null;

  if (gt?.reserveUsd != null && capValue != null && capValue > 0) {
    const ratio = (gt.reserveUsd / capValue) * 100;
    facts.add({
      key: "derived.liquidity_ratio",
      label: "Reserves as share of market cap",
      raw: ratio,
      display: fmtShare(ratio),
      source: {
        requests: [...new Set([...facts.must("gt.reserve").source.requests, ...facts.must(capKey!).source.requests])],
        formula: "aggregate DEX reserves / market capitalization",
        inputs: [facts.must("gt.reserve").id, facts.must(capKey!).id],
      },
      provider: "derived",
      unit: "pct",
    });
  }

  if (gt?.priceUsd != null && cg?.priceUsd != null && cg.priceUsd > 0) {
    const divergence = (Math.abs(gt.priceUsd - cg.priceUsd) / cg.priceUsd) * 100;
    facts.add({
      key: "derived.price_divergence",
      label: "DEX vs market price gap",
      raw: divergence,
      display: fmtShare(divergence),
      source: {
        requests: [...new Set([...facts.must("gt.price").source.requests, ...facts.must("cg.price").source.requests])],
        formula: "absolute difference between the deepest pool price and the Coingecko price, over the Coingecko price",
        inputs: [facts.must("gt.price").id, facts.must("cg.price").id],
      },
      provider: "derived",
      unit: "pct",
    });
  }

  const volumeKey = cg?.volume24h != null ? "cg.volume_24h" : gt?.volume24h != null ? "gt.volume_24h" : null;
  if (volumeKey && capValue != null && capValue > 0) {
    const volume = facts.must(volumeKey).raw as number;
    const turnover = (volume / capValue) * 100;
    facts.add({
      key: "derived.turnover",
      label: "Day volume as share of market cap",
      raw: turnover,
      display: fmtShare(turnover),
      source: {
        requests: [...new Set([...facts.must(volumeKey).source.requests, ...facts.must(capKey!).source.requests])],
        formula: "day volume / market capitalization",
        inputs: [facts.must(volumeKey).id, facts.must(capKey!).id],
      },
      provider: "derived",
      unit: "pct",
    });
  }
}

function summarizeSources(requests: { provider: Provider; ok: boolean; error?: string }[]): RunRecord["sources"] {
  const providers: Provider[] = ["coingecko", "geckoterminal", "solana-rpc"];
  return providers.map((provider) => {
    const owned = requests.filter((request) => request.provider === provider);
    if (owned.length === 0) {
      return { provider, status: "unavailable", note: "no request was made" };
    }
    const failed = owned.filter((request) => !request.ok);
    if (failed.length === 0) {
      return { provider, status: "ok", note: `${owned.length} request(s) succeeded` };
    }
    if (failed.length === owned.length) {
      return { provider, status: "unavailable", note: failed[0].error ?? "all requests failed" };
    }
    return { provider, status: "degraded", note: `${failed.length} of ${owned.length} request(s) failed` };
  });
}


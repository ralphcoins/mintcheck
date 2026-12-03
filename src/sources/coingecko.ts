import type { HttpClient } from "../http.ts";
import { SourceError } from "../http.ts";
import type { Config } from "../config.ts";
import type { HttpResult } from "../types.ts";

export interface CoinSearchHit {
  id: string;
  name: string;
  symbol: string;
  market_cap_rank: number | null;
}

export interface CoinSearchResponse {
  coins: CoinSearchHit[];
}

export interface CoinMarketData {
  current_price?: Record<string, number | null>;
  market_cap?: Record<string, number | null>;
  fully_diluted_valuation?: Record<string, number | null>;
  total_volume?: Record<string, number | null>;
  high_24h?: Record<string, number | null>;
  low_24h?: Record<string, number | null>;
  price_change_percentage_24h?: number | null;
  price_change_percentage_7d?: number | null;
  price_change_percentage_30d?: number | null;
  ath?: Record<string, number | null>;
  ath_change_percentage?: Record<string, number | null>;
  circulating_supply?: number | null;
  total_supply?: number | null;
  max_supply?: number | null;
  last_updated?: string | null;
}

export interface CoinDetail {
  id: string;
  symbol: string;
  name: string;
  asset_platform_id?: string | null;
  platforms?: Record<string, string>;
  detail_platforms?: Record<string, { decimal_place?: number | null; contract_address?: string | null }>;
  categories?: string[];
  market_cap_rank?: number | null;
  market_data?: CoinMarketData;
  last_updated?: string;
}

export interface MarketRow {
  id: string;
  symbol: string;
  name: string;
  current_price?: number | null;
  market_cap?: number | null;
  market_cap_rank?: number | null;
  total_volume?: number | null;
  price_change_percentage_24h?: number | null;
}

export class CoingeckoSource {
  #http: HttpClient;
  #config: Config;

  constructor(http: HttpClient, config: Config) {
    this.#http = http;
    this.#config = config;
  }

  get plan(): string {
    return this.#config.coingeckoPlan;
  }

  get authenticated(): boolean {
    return Boolean(this.#config.coingeckoKey);
  }

  #url(path: string, params: Record<string, string | number | boolean> = {}): string {
    const url = new URL(`${this.#config.coingeckoBaseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  async search(query: string): Promise<HttpResult<CoinSearchResponse>> {
    return this.#withThrottleWait(() =>
      this.#http.getJson<CoinSearchResponse>("coingecko", this.#url("/search", { query }), {
        ttlMs: 600_000,
      }),
    );
  }

  async coinById(id: string): Promise<HttpResult<CoinDetail> | null> {
    return this.#withThrottleWait(() =>
      this.#getOrNull<CoinDetail>(
        this.#url(`/coins/${encodeURIComponent(id)}`, {
          localization: false,
          tickers: false,
          community_data: false,
          developer_data: false,
          sparkline: false,
        }),
      ),
    );
  }

  async coinByMint(mint: string): Promise<HttpResult<CoinDetail> | null> {
    return this.#withThrottleWait(() =>
      this.#getOrNull<CoinDetail>(
        this.#url(`/coins/solana/contract/${encodeURIComponent(mint)}`, {
          localization: false,
          tickers: false,
          community_data: false,
          developer_data: false,
          sparkline: false,
        }),
      ),
    );
  }

  async categoryList(): Promise<HttpResult<Array<{ category_id: string; name: string }>>> {
    return this.#withThrottleWait(() =>
      this.#http.getJson<Array<{ category_id: string; name: string }>>(
        "coingecko",
        this.#url("/coins/categories/list"),
        { ttlMs: 86_400_000 },
      ),
    );
  }

  async marketsByIds(ids: string[]): Promise<HttpResult<MarketRow[]>> {
    return this.#http.getJson<MarketRow[]>(
      "coingecko",
      this.#url("/coins/markets", { vs_currency: "usd", ids: ids.join(","), per_page: Math.max(1, ids.length), page: 1 }),
      { ttlMs: 120_000 },
    );
  }

  async marketsByCategory(category: string, perPage = 100): Promise<HttpResult<MarketRow[]>> {
    return this.#withThrottleWait(() =>
      this.#http.getJson<MarketRow[]>(
        "coingecko",
        this.#url("/coins/markets", {
          vs_currency: "usd",
          category,
          order: "market_cap_desc",
          per_page: perPage,
          page: 1,
        }),
        { ttlMs: 300_000 },
      ),
    );
  }

  // Coingecko's public limit is per minute, which is longer than the HTTP layer's whole
  // backoff window, so a throttled identity call waits out part of that window and tries
  // again before the caller is allowed to degrade or drop the token.
  async #withThrottleWait<T>(run: () => Promise<T>): Promise<T> {
    const base = this.#config.coingeckoThrottleWaitMs;
    const waits = base > 0 ? [base, base * 2] : [];
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await run();
      } catch (error) {
        const throttled = error instanceof SourceError && error.meta?.status === 429;
        if (!throttled || attempt >= waits.length) throw error;
        await new Promise((resolve) => setTimeout(resolve, waits[attempt]));
      }
    }
  }

  async #getOrNull<T>(url: string): Promise<HttpResult<T> | null> {
    try {
      return await this.#http.getJson<T>("coingecko", url);
    } catch (error) {
      if (error instanceof SourceError && error.meta && (error.meta.status === 404 || error.meta.status === 400)) {
        return null;
      }
      throw error;
    }
  }
}

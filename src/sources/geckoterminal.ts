import type { HttpClient } from "../http.ts";
import { SourceError } from "../http.ts";
import type { Config } from "../config.ts";
import type { HttpResult } from "../types.ts";

export interface GtTokenAttributes {
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  coingecko_coin_id?: string | null;
  price_usd?: string | null;
  total_reserve_in_usd?: string | null;
  volume_usd?: Record<string, string | null>;
  market_cap_usd?: string | null;
  fdv_usd?: string | null;
  total_supply?: string | null;
  normalized_total_supply?: string | null;
  holder_count?: number | null;
  twitter_handle?: string | null;
  websites?: string[];
}

export interface GtPoolAttributes {
  address: string;
  name: string;
  base_token_price_usd?: string | null;
  quote_token_price_usd?: string | null;
  token_price_usd?: string | null;
  reserve_in_usd?: string | null;
  volume_usd?: Record<string, string | null>;
  price_change_percentage?: Record<string, string | null>;
  pool_created_at?: string | null;
  transactions?: Record<string, { buys?: number; sells?: number }>;
}

export interface GtPool {
  id: string;
  attributes: GtPoolAttributes;
  relationships?: {
    base_token?: { data?: { id?: string } };
    quote_token?: { data?: { id?: string } };
    dex?: { data?: { id?: string } };
  };
}

export interface GtHolderDistribution {
  count: number;
  distribution_percentage: Record<string, string>;
  last_updated?: string | null;
}

export interface GtTokenInfoAttributes {
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  holders?: GtHolderDistribution | null;
  gt_score?: number | null;
  mint_authority?: string | null;
  freeze_authority?: string | null;
  is_honeypot?: string | null;
  developer_holding_percentage?: string | null;
  categories?: string[] | null;
}

export interface GtTokenInfoResponse {
  data: { id: string; attributes: GtTokenInfoAttributes };
}

export interface GtTokenResponse {
  data: { id: string; attributes: GtTokenAttributes };
}

export interface GtPoolsResponse {
  data: GtPool[];
}

export class GeckoTerminalSource {
  #http: HttpClient;
  #config: Config;

  constructor(http: HttpClient, config: Config) {
    this.#http = http;
    this.#config = config;
  }

  async token(mint: string): Promise<HttpResult<GtTokenResponse> | null> {
    try {
      return await this.#http.getJson<GtTokenResponse>(
        "geckoterminal",
        `${this.#config.geckoTerminalBaseUrl}/networks/solana/tokens/${encodeURIComponent(mint)}`,
        { ttlMs: 120_000 },
      );
    } catch (error) {
      if (error instanceof SourceError && error.meta && error.meta.status === 404) return null;
      throw error;
    }
  }

  async info(mint: string): Promise<HttpResult<GtTokenInfoResponse> | null> {
    try {
      return await this.#http.getJson<GtTokenInfoResponse>(
        "geckoterminal",
        `${this.#config.geckoTerminalBaseUrl}/networks/solana/tokens/${encodeURIComponent(mint)}/info`,
        { ttlMs: 300_000 },
      );
    } catch (error) {
      if (error instanceof SourceError && error.meta && error.meta.status === 404) return null;
      throw error;
    }
  }

  async pools(mint: string): Promise<HttpResult<GtPoolsResponse>> {
    return this.#http.getJson<GtPoolsResponse>(
      "geckoterminal",
      `${this.#config.geckoTerminalBaseUrl}/networks/solana/tokens/${encodeURIComponent(mint)}/pools?page=1`,
      { ttlMs: 120_000 },
    );
  }
}

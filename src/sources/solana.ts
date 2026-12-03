import type { HttpClient } from "../http.ts";
import type { Config } from "../config.ts";
import type { HttpResult } from "../types.ts";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export interface MintAccountInfo {
  decimals: number;
  supply: string;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  isInitialized?: boolean;
  extensions?: Array<{ extension?: string; state?: unknown }> | Record<string, unknown>;
}

export interface AccountInfoResult {
  jsonrpc: string;
  result: {
    context?: { slot?: number };
    value: {
      data: { parsed?: { info?: MintAccountInfo; type?: string }; program?: string };
      owner: string;
      executable: boolean;
      lamports: number;
      space: number;
    } | null;
  } | null;
  error?: { code: number; message: string };
}

export interface LargestAccountsResult {
  jsonrpc: string;
  result?: { value: Array<{ address: string; amount: string; decimals: number; uiAmount: number | null }> } | null;
  error?: { code: number; message: string };
}

export class SolanaSource {
  #http: HttpClient;
  #config: Config;

  constructor(http: HttpClient, config: Config) {
    this.#http = http;
    this.#config = config;
  }

  async mintAccount(mint: string): Promise<HttpResult<AccountInfoResult>> {
    return this.#http.postJson<AccountInfoResult>("solana-rpc", this.#config.solanaRpcUrl, {
      jsonrpc: "2.0",
      id: 1,
      method: "getAccountInfo",
      params: [mint, { encoding: "jsonParsed" }],
    });
  }

  async largestAccounts(mint: string): Promise<HttpResult<LargestAccountsResult>> {
    return this.#http.postJson<LargestAccountsResult>("solana-rpc", this.#config.solanaRpcUrl, {
      jsonrpc: "2.0",
      id: 1,
      method: "getTokenLargestAccounts",
      params: [mint],
    });
  }
}

export function programLabel(owner: string | null | undefined): string {
  if (owner === TOKEN_2022_PROGRAM) return "Token-2022";
  if (owner === TOKEN_PROGRAM) return "SPL Token";
  return owner ?? "unknown";
}

export function extensionNames(info: MintAccountInfo): string[] {
  const extensions = info.extensions;
  if (!extensions) return [];
  if (Array.isArray(extensions)) {
    return extensions.map((entry) => entry.extension ?? "unknown").filter(Boolean) as string[];
  }
  return Object.keys(extensions);
}

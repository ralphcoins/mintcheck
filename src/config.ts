import { resolve } from "node:path";

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface Config {
  coingeckoBaseUrl: string;
  coingeckoKey: string | null;
  coingeckoKeyHeader: string;
  coingeckoPlan: string;
  coingeckoThrottleWaitMs: number;
  geckoTerminalBaseUrl: string;
  solanaRpcUrl: string;
  dataDir: string;
  port: number;
  llm: LlmConfig | null;
  minIntervalMs: Record<string, number>;
  cacheTtlMs: Record<string, number>;
  fixtureDir: string | null;
}

function num(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (env === process.env) {
    try {
      process.loadEnvFile?.();
    } catch {
      // no .env file: every variable is optional
    }
  }
  const key = (env.COINGECKO_API_KEY ?? "").trim();
  const plan = (env.COINGECKO_PLAN ?? (key ? "analyst" : "public")).trim().toLowerCase();
  const explicitBase = (env.COINGECKO_BASE_URL ?? "").trim();
  const isDemo = plan === "demo";
  const coingeckoBaseUrl =
    explicitBase ||
    (key ? (isDemo ? "https://api.coingecko.com/api/v3" : "https://pro-api.coingecko.com/api/v3") : "https://api.coingecko.com/api/v3");
  const llmKey = (env.OPENAI_API_KEY ?? "").trim();
  const llmBase = (env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").trim();
  const llmModel = (env.OPENAI_MODEL ?? "").trim();
  return {
    coingeckoBaseUrl,
    coingeckoKey: key || null,
    coingeckoKeyHeader: isDemo ? "x-cg-demo-api-key" : "x-cg-pro-api-key",
    coingeckoPlan: plan,
    coingeckoThrottleWaitMs: env.COINGECKO_THROTTLE_WAIT_MS === "0"
      ? 0
      : num(env.COINGECKO_THROTTLE_WAIT_MS, 20_000),
    geckoTerminalBaseUrl: (env.GECKOTERMINAL_BASE_URL ?? "https://api.geckoterminal.com/api/v2").trim(),
    solanaRpcUrl: (env.SOLANA_RPC_URL ?? "https://solana-rpc.publicnode.com").trim(),
    dataDir: resolve(env.DATA_DIR ?? "data"),
    port: num(env.PORT, 4173),
    llm: llmKey && llmModel ? { baseUrl: llmBase, apiKey: llmKey, model: llmModel } : null,
    minIntervalMs: {
      coingecko: num(env.COINGECKO_MIN_INTERVAL_MS, key ? 300 : 4000),
      geckoterminal: num(env.GECKOTERMINAL_MIN_INTERVAL_MS, 2200),
      "solana-rpc": num(env.SOLANA_MIN_INTERVAL_MS, 400),
    },
    cacheTtlMs: {
      coingecko: num(env.COINGECKO_CACHE_TTL_MS, 120_000),
      geckoterminal: num(env.GECKOTERMINAL_CACHE_TTL_MS, 120_000),
      "solana-rpc": num(env.SOLANA_CACHE_TTL_MS, 30_000),
    },
    fixtureDir: (env.FIXTURE_DIR ?? "").trim() || null,
  };
}

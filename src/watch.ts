import { join } from "node:path";
import type { Config } from "./config.ts";
import { runCheck } from "./analyze.ts";
import { appendAlert, readWatchState, readWatchlist, saveRun, writeWatchState } from "./store.ts";
import type { AlertRecord, WatchState } from "./store.ts";
import { fmtUsd } from "./format.ts";

export interface WatchOptions {
  cycles?: number;
  intervalSeconds?: number;
  priceMovePct?: number;
  watchlistPath?: string;
  log?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

export interface WatchTick {
  token: string;
  runId: string;
  bucket: string;
  score: number;
  alerts: string[];
}

export async function watchTick(
  config: Config,
  watchlist: string[],
  state: WatchState,
  log: (line: string) => void,
  options: {
    fixtures?: Record<string, { status: number; body: unknown; fetchedAt?: string }> | null;
    now?: () => number;
    priceMovePct?: number;
  } = {},
): Promise<WatchState> {
  for (const token of watchlist) {
    try {
      const bundle = await runCheck(token, config, { fixtures: options.fixtures ?? null, now: options.now });
      const record = bundle.record;
      await saveRun(config.dataDir, bundle);
      const previous = state.tokens[record.identity.mint];
      const alerts: string[] = [];
      if (!previous) {
        alerts.push(`first check: ${record.verdict.bucket} risk, score ${record.verdict.score}`);
      } else {
        if (previous.bucket !== record.verdict.bucket) {
          alerts.push(`verdict moved from ${previous.bucket} to ${record.verdict.bucket} (score ${previous.score} to ${record.verdict.score})`);
        }
        if (record.verdict.failedHigh > 0 && previous.score >= record.verdict.score + 30) {
          alerts.push(`a high-severity check now fails`);
        }
        const price = record.facts.find((fact) => fact.key === "cg.price")?.raw;
        if (typeof price === "number" && previous.priceUsd) {
          const move = ((price - previous.priceUsd) / previous.priceUsd) * 100;
          const threshold = options.priceMovePct ?? 10;
          if (Math.abs(move) >= threshold) {
            alerts.push(`price moved ${move > 0 ? "+" : ""}${move.toFixed(2)}% to ${fmtUsd(price)}`);
          }
        }
      }
      state.tokens[record.identity.mint] = {
        lastRunId: record.id,
        bucket: record.verdict.bucket,
        score: record.verdict.score,
        priceUsd: (record.facts.find((fact) => fact.key === "cg.price")?.raw as number | undefined) ?? null,
        mintAuthority: record.facts.find((fact) => fact.key === "rpc.mint_authority")?.raw as string | null | undefined,
        checkedAt: record.createdAt,
      };
      for (const message of alerts) {
        const alert = {
          at: record.createdAt,
          runId: record.id,
          mint: record.identity.mint,
          symbol: record.identity.symbol,
          kind: message.includes("verdict") ? "verdict" : message.includes("price") ? "price" : "check",
          message,
        };
        await appendAlert(config.dataDir, alert);
        await notify(alert, log);
        log(`  alert ${record.identity.symbol}: ${message}`);
      }
      log(`checked ${record.identity.symbol} (${record.identity.mint.slice(0, 6)}…): ${record.verdict.bucket} ${record.verdict.score} · run ${record.id}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`  failed ${token}: ${message}`);
    }
  }
  return state;
}

export async function runWatch(config: Config, options: WatchOptions = {}): Promise<void> {
  const log = options.log ?? ((line: string) => console.log(line));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const watchlistPath = options.watchlistPath ?? join(process.cwd(), "config", "watchlist.json");
  const watchlistConfig = await readWatchlist(watchlistPath);
  const watchlist = watchlistConfig.tokens;
  if (watchlist.length === 0) {
    log(`watchlist at ${watchlistPath} is empty; nothing to watch`);
    return;
  }
  const intervalSeconds = options.intervalSeconds ?? watchlistConfig.intervalSeconds;
  const priceMovePct = options.priceMovePct ?? watchlistConfig.priceMovePct;
  const maxCycles = options.cycles ?? Number.POSITIVE_INFINITY;
  log(`watching ${watchlist.length} token(s) every ${intervalSeconds}s with a ${priceMovePct}% price-move threshold; each cycle writes a run and alerts only when a verdict, a high-severity check or the price changes`);
  let state = await readWatchState(config.dataDir);
  for (let cycle = 1; cycle <= maxCycles; cycle += 1) {
    log(`cycle ${cycle} · ${new Date().toISOString()}`);
    state = await watchTick(config, watchlist, state, log, { priceMovePct });
    await writeWatchState(config.dataDir, state);
    if (cycle < maxCycles) {
      log(`sleeping ${intervalSeconds}s`);
      await sleep(intervalSeconds * 1000);
    }
  }
  log("watch loop finished");
}

async function notify(alert: AlertRecord, log: (line: string) => void): Promise<void> {
  const webhook = (process.env.ALERT_WEBHOOK_URL ?? "").trim();
  if (!webhook) return;
  try {
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source: "mintcheck", ...alert }),
      signal: AbortSignal.timeout(8_000),
    });
    log(`  webhook ${response.status} for ${alert.symbol}`);
  } catch (error) {
    log(`  webhook failed for ${alert.symbol}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

#!/usr/bin/env node
import { loadConfig } from "./config.ts";
import { explainError, runCheck } from "./analyze.ts";
import { readIndex, saveRun, verifyRun } from "./store.ts";
import { renderMemo } from "./memo.ts";
import { createApp, factsFromRecord } from "./server.ts";
import { runWatch } from "./watch.ts";
import { pathToFileURL } from "node:url";

function argValue(args: string[], name: string): string | null {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return null;
  return args[index + 1] ?? null;
}

function positional(args: string[]): string[] {
  const out: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg.startsWith("--")) {
      if (args[index + 1] && !args[index + 1].startsWith("--")) index += 1;
      continue;
    }
    out.push(arg);
  }
  return out;
}

function requireNode(): void {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 18)) {
    console.error(`MintCheck needs Node 22.18 or newer for native TypeScript; this is ${process.versions.node}. Set it with \`nvm use\` (see .nvmrc) or fnm.`);
    process.exit(1);
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  requireNode();
  const [command, ...args] = argv;
  const config = loadConfig();
  if (!command || command === "help" || command === "--help") {
    console.log(`MintCheck — grounded due diligence for Solana tokens

  npm run check -- <ticker or mint>    run one check, print the memo
  npm start                            serve the app (default http://localhost:${config.port})
  npm run watch -- [--cycles N]        run the watch daemon
  npm run verify -- <run id>           recompute response hashes and grounding
  npm run runs                         list stored runs

Environment: COINGECKO_API_KEY, COINGECKO_PLAN, COINGECKO_BASE_URL, SOLANA_RPC_URL,
             OPENAI_API_KEY, OPENAI_BASE_URL, OPENAI_MODEL, PORT, DATA_DIR`);
    return;
  }

  if (command === "check") {
    const input = positional(args)[0];
    if (!input) throw new Error("usage: check <ticker or mint>");
    const bundle = await runCheck(input, config);
    await saveRun(config.dataDir, bundle);
    const rendered = renderMemo(bundle.record.sections, factsFromRecord(bundle.record));
    if (args.includes("--json")) {
      console.log(JSON.stringify(bundle.record, null, 2));
      return;
    }
    console.log(rendered.text);
    console.log("");
    console.log(`run     ${bundle.record.id}`);
    console.log(`verdict ${bundle.record.verdict.bucket} · score ${bundle.record.verdict.score}`);
    console.log(`ground  ${bundle.record.grounding.figures} figures, ${bundle.record.grounding.traced} traced, ${bundle.record.grounding.untraced} untraced, ${bundle.record.requests.length} requests`);
    console.log(`stored  ${config.dataDir}/runs/${bundle.record.id}`);
    return;
  }

  if (command === "serve") {
    const port = Number(argValue(args, "port") ?? config.port);
    const server = createApp({ ...config, port });
    server.listen(port, () => {
      console.log(`MintCheck listening on http://localhost:${port}`);
      console.log(`Coingecko: ${config.coingeckoKey ? `${config.coingeckoPlan} (keyed)` : "public tier"} · RPC: ${config.solanaRpcUrl}`);
    });
    return;
  }

  if (command === "watch") {
    const cycles = argValue(args, "cycles");
    const interval = argValue(args, "interval");
    const priceMove = argValue(args, "price-move");
    await runWatch(config, {
      cycles: cycles ? Number(cycles) : undefined,
      intervalSeconds: interval ? Number(interval) : undefined,
      priceMovePct: priceMove ? Number(priceMove) : undefined,
    });
    return;
  }

  if (command === "verify") {
    const id = positional(args)[0];
    if (!id) throw new Error("usage: verify <run id>");
    const report = await verifyRun(config.dataDir, id);
    console.log(`run ${report.runId}: ${report.ok ? "verified" : "FAILED"}`);
    console.log(`responses ${report.responses.filter((entry) => entry.ok).length}/${report.responses.length} match their recorded SHA-256`);
    console.log(`facts     ${report.rederivation.matched}/${report.rederivation.checked} source figures re-derived from their JSON paths; facts hash ${report.facts.ok ? "matches" : "MISMATCH"}`);
    console.log(`derived   ${report.rederivation.notRederivable} computed, policy or list-valued facts covered by the facts hash`);
    console.log(`grounding ${report.grounding.figures} figures, ${report.grounding.traced} traced, ${report.grounding.untraced} untraced`);
    report.problems.forEach((problem) => console.log(`  problem: ${problem}`));
    if (!report.ok) process.exitCode = 1;
    return;
  }

  if (command === "runs") {
    const runs = await readIndex(config.dataDir);
    if (runs.length === 0) {
      console.log("no runs stored yet");
      return;
    }
    for (const run of runs) {
      console.log(`${run.createdAt}  ${run.bucket.padEnd(8)} ${String(run.score).padStart(3)}  ${run.symbol.padEnd(10)} ${run.id}`);
    }
    return;
  }

  throw new Error(`unknown command ${command}`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(explainError(error));
    process.exitCode = 1;
  });
}

import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "./config.ts";
import { runCheck } from "./analyze.ts";
import { FactStore } from "./facts.ts";
import { renderMemo } from "./memo.ts";
import { UnsupportedToken, explainError } from "./analyze.ts";
import {
  RunNotFound,
  loadRun,
  readAlerts,
  readIndex,
  readWatchlist,
  saveRun,
  verifyRun,
} from "./store.ts";
import type { RunRecord } from "./types.ts";
import { auditPage, apiPage, dashboardPage, errorPage, howPage, memoPage, runsPage } from "./pages.ts";

const here = dirname(fileURLToPath(import.meta.url));

export function factsFromRecord(record: RunRecord): FactStore {
  const facts = new FactStore();
  for (const fact of record.facts) {
    facts.add({
      key: fact.key,
      label: fact.label,
      raw: fact.raw,
      display: fact.display,
      source: fact.source,
      unit: fact.unit,
      provider: fact.provider,
      verified: fact.verified,
    });
  }
  return facts;
}

export function createApp(config: Config): Server {
  return createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", `http://localhost:${config.port}`);
    const path = url.pathname;
    try {
      if (request.method === "GET" && path === "/assets/styles.css") {
        return send(response, 200, await readFile(join(here, "ui", "styles.css"), "utf8"), "text/css");
      }
      if (request.method === "GET" && path === "/assets/app.js") {
        return send(response, 200, await readFile(join(here, "ui", "app.js"), "utf8"), "text/javascript");
      }
      if (request.method === "GET" && path === "/") {
        const runs = await readIndex(config.dataDir);
        const alerts = await readAlerts(config.dataDir);
        const watchlist = await readWatchlistSafe(config);
        return send(response, 200, dashboardPage({
          runs,
          alerts,
          watchlist: watchlist.tokens,
          plan: config.coingeckoKey ? config.coingeckoPlan : "public tier",
          authenticated: Boolean(config.coingeckoKey),
        }));
      }
      if (request.method === "GET" && path === "/runs") {
        return send(response, 200, runsPage({ runs: await readIndex(config.dataDir) }));
      }
      if (request.method === "GET" && path === "/how") {
        return send(response, 200, howPage());
      }
      if (request.method === "GET" && path === "/api") {
        return send(response, 200, apiPage());
      }
      if (request.method === "GET" && path === "/api/health") {
        return json(response, 200, {
          ok: true,
          coingecko: { plan: config.coingeckoPlan, keyed: Boolean(config.coingeckoKey), base: config.coingeckoBaseUrl },
          geckoterminal: config.geckoTerminalBaseUrl,
          solanaRpc: config.solanaRpcUrl,
          llm: config.llm ? { model: config.llm.model, base: config.llm.baseUrl } : null,
          latestRun: (await readIndex(config.dataDir))[0]?.id ?? null,
        });
      }
      if (request.method === "GET" && path === "/api/runs") {
        return json(response, 200, { runs: await readIndex(config.dataDir) });
      }
      const runMatch = path.match(/^\/run\/([^/]+)$/);
      if (request.method === "GET" && runMatch) {
        const bundle = await loadRunOr404(config, response, decodeURIComponent(runMatch[1]));
        if (!bundle) return;
        const rendered = renderMemo(bundle.record.sections, factsFromRecord(bundle.record));
        return send(response, 200, memoPage({ record: bundle.record, rendered: rendered.html }));
      }
      const auditMatch = path.match(/^\/run\/([^/]+)\/audit$/);
      if (request.method === "GET" && auditMatch) {
        const id = decodeURIComponent(auditMatch[1]);
        const bundle = await loadRunOr404(config, response, id);
        if (!bundle) return;
        const verification = url.searchParams.get("verify") ? await verifyRun(config.dataDir, id) : null;
        return send(response, 200, auditPage({ record: bundle.record, verification }));
      }
      const evidenceMatch = path.match(/^\/run\/([^/]+)\/evidence\/([^/]+)$/);
      if (request.method === "GET" && evidenceMatch) {
        const bundle = await loadRunOr404(config, response, decodeURIComponent(evidenceMatch[1]));
        if (!bundle) return;
        const requestId = decodeURIComponent(evidenceMatch[2]);
        if (!/^req_\d{4}$/.test(requestId)) return send(response, 404, "no stored response for that request id", "text/plain");
        const stored = bundle.responses[requestId];
        if (!stored) return send(response, 404, "no stored response for that request id", "text/plain");
        const pretty = safePretty(stored.bodyText);
        return send(response, 200, pretty, "application/json");
      }
      const apiRunMatch = path.match(/^\/api\/run\/([^/]+)$/);
      if (request.method === "GET" && apiRunMatch) {
        const bundle = await loadRunOr404(config, response, decodeURIComponent(apiRunMatch[1]));
        if (!bundle) return;
        return json(response, 200, bundle.record);
      }
      const apiVerifyMatch = path.match(/^\/api\/verify\/([^/]+)$/);
      if (request.method === "GET" && apiVerifyMatch) {
        const id = decodeURIComponent(apiVerifyMatch[1]);
        try {
          return json(response, 200, await verifyRun(config.dataDir, id));
        } catch (error) {
          if (error instanceof RunNotFound) return json(response, 404, { error: error.message });
          throw error;
        }
      }
      if (request.method === "POST" && (path === "/check" || path === "/api/check")) {
        const contentType = request.headers["content-type"] ?? "";
        let token = "";
        let raw = "";
        try {
          raw = await readBody(request);
        } catch {
          return badBody(path, response, "the request body is larger than this server accepts");
        }
        if (contentType.includes("application/json")) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw || "{}");
          } catch {
            return badBody(path, response, "the request body is not valid JSON");
          }
          const supplied = parsed && typeof parsed === "object" ? (parsed as { token?: unknown }).token : undefined;
          token = typeof supplied === "string" ? supplied : "";
        } else {
          token = new URLSearchParams(raw).get("token") ?? "";
        }
        if (!token.trim()) {
          return path === "/api/check"
            ? json(response, 400, { error: "token is required" })
            : send(response, 400, errorPage("Give a ticker or a mint address."));
        }
        try {
          const bundle = await runCheck(token, config);
          await saveRun(config.dataDir, bundle);
          if (path === "/api/check") return json(response, 200, bundle.record);
          response.writeHead(303, { location: `/run/${bundle.record.id}` });
          return response.end();
        } catch (error) {
          const message = explainError(error);
          if (path === "/api/check") {
            return json(response, error instanceof UnsupportedToken ? 400 : 500, { error: message });
          }
          return send(response, error instanceof UnsupportedToken ? 400 : 500, errorPage(message));
        }
      }
      return send(response, 404, errorPage("no such page"), "text/html; charset=utf-8");
    } catch (error) {
      if (error instanceof RunNotFound) return send(response, 404, errorPage(error.message));
      const message = error instanceof Error ? error.message : String(error);
      return send(response, 500, errorPage(message));
    }
  });
}

function badBody(path: string, response: ServerResponse, message: string) {
  if (path === "/api/check") return json(response, 400, { error: message });
  return send(response, 400, errorPage(`That request was rejected: ${message}. Send {"token": "<ticker or mint>"} as JSON, or a token field as form data.`));
}

async function loadRunOr404(config: Config, response: ServerResponse, id: string) {
  try {
    return await loadRun(config.dataDir, id);
  } catch (error) {
    if (error instanceof RunNotFound) {
      send(response, 404, errorPage(error.message));
      return null;
    }
    throw error;
  }
}

async function readWatchlistSafe(config: Config): Promise<{ tokens: string[] }> {
  try {
    return await readWatchlist(join(process.cwd(), "config", "watchlist.json"));
  } catch {
    return { tokens: [] };
  }
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error("request body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function send(response: ServerResponse, status: number, body: string, type = "text/html; charset=utf-8"): void {
  response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  response.end(body);
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body, null, 2));
}

function safePretty(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

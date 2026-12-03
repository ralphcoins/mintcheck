import { mkdir, readFile, readdir, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256 } from "./http.ts";
import { rederiveFacts } from "./rederive.ts";
import type { RederiveReport } from "./rederive.ts";
import { validateGrounding } from "./grounding.ts";
import { renderMemo } from "./memo.ts";
import { FactStore } from "./facts.ts";
import type { RunBundle, RunRecord, ResponseRecord } from "./types.ts";

export interface RunIndexEntry {
  id: string;
  createdAt: string;
  mint: string;
  symbol: string;
  name: string;
  bucket: string;
  score: number;
  mode: string;
}

export interface VerifyReport {
  ok: boolean;
  runId: string;
  responses: { id: string; url: string; expected: string; actual: string; ok: boolean }[];
  facts: { recorded: string; actual: string; ok: boolean };
  rederivation: RederiveReport;
  grounding: { ok: boolean; figures: number; traced: number; untraced: number };
  problems: string[];
}

export class RunNotFound extends Error {
  constructor(message = "no run with that id") {
    super(message);
    this.name = "RunNotFound";
  }
}

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

export function assertRunId(id: string): string {
  if (!RUN_ID.test(id) || id.includes("..")) {
    throw new RunNotFound("that run id is not valid");
  }
  return id;
}

export function runDir(dataDir: string, id: string): string {
  return join(dataDir, "runs", id);
}

export async function saveRun(dataDir: string, bundle: RunBundle): Promise<string> {
  const dir = runDir(dataDir, bundle.record.id);
  await mkdir(join(dir, "responses"), { recursive: true });
  await writeFile(join(dir, "run.json"), JSON.stringify(bundle.record, null, 2));
  for (const [id, response] of Object.entries(bundle.responses)) {
    await writeFile(join(dir, "responses", `${id}.json`), response.bodyText);
  }
  const index = await readIndex(dataDir);
  const entry: RunIndexEntry = {
    id: bundle.record.id,
    createdAt: bundle.record.createdAt,
    mint: bundle.record.identity.mint,
    symbol: bundle.record.identity.symbol,
    name: bundle.record.identity.name,
    bucket: bundle.record.verdict.bucket,
    score: bundle.record.verdict.score,
    mode: bundle.record.mode,
  };
  const without = index.filter((item) => item.id !== entry.id);
  without.unshift(entry);
  await writeFile(join(dataDir, "index.json"), JSON.stringify(without.slice(0, 500), null, 2));
  return dir;
}

export async function readIndex(dataDir: string): Promise<RunIndexEntry[]> {
  try {
    const raw = await readFile(join(dataDir, "index.json"), "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    // fall through: a cloned repository ships runs without the generated index
  }
  return scanRuns(dataDir);
}

async function scanRuns(dataDir: string): Promise<RunIndexEntry[]> {
  let names: string[];
  try {
    names = await readdir(join(dataDir, "runs"));
  } catch {
    return [];
  }
  const entries: RunIndexEntry[] = [];
  for (const name of names) {
    try {
      const raw = await readFile(join(dataDir, "runs", name, "run.json"), "utf8");
      const record = JSON.parse(raw) as RunRecord;
      entries.push({
        id: record.id,
        createdAt: record.createdAt,
        mint: record.identity.mint,
        symbol: record.identity.symbol,
        name: record.identity.name,
        bucket: record.verdict.bucket,
        score: record.verdict.score,
        mode: record.mode,
      });
    } catch {
      continue;
    }
  }
  return entries.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export async function loadRun(dataDir: string, id: string): Promise<RunBundle> {
  const safeId = assertRunId(id);
  const dir = runDir(dataDir, safeId);
  let recordRaw: string;
  try {
    recordRaw = await readFile(join(dir, "run.json"), "utf8");
  } catch {
    throw new RunNotFound("no run with that id");
  }
  const record = JSON.parse(recordRaw) as RunRecord;
  const responses: Record<string, ResponseRecord> = {};
  let files: string[] = [];
  try {
    files = await readdir(join(dir, "responses"));
  } catch {
    files = [];
  }
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const requestId = file.replace(/\.json$/, "");
    const bodyText = await readFile(join(dir, "responses", file), "utf8");
    const meta = record.requests.find((request) => request.id === requestId);
    if (!meta) continue;
    responses[requestId] = { ...meta, bodyText };
  }
  return { record, responses };
}

export async function verifyRun(dataDir: string, id: string): Promise<VerifyReport> {
  const bundle = await loadRun(dataDir, id);
  const problems: string[] = [];
  const responses = bundle.record.requests.map((request) => {
    const stored = bundle.responses[request.id];
    const actual = stored ? sha256(stored.bodyText) : "";
    const ok = stored ? actual === request.sha256 : request.status === 0;
    if (!ok) problems.push(`response ${request.id} (${request.url}) does not match its recorded hash`);
    return { id: request.id, url: request.url, expected: request.sha256, actual, ok };
  });

  const actualFactsHash = sha256(JSON.stringify(bundle.record.facts));
  const factsOk = actualFactsHash === bundle.record.factsHash;
  if (!factsOk) {
    problems.push("the facts in run.json do not match the hash recorded when the run was written");
  }

  const bodies = new Map<string, unknown>();
  for (const [requestId, response] of Object.entries(bundle.responses)) {
    try {
      bodies.set(requestId, JSON.parse(response.bodyText));
    } catch {
      problems.push(`stored response ${requestId} is not valid JSON`);
    }
  }
  const rederivation = rederiveFacts(bundle.record, bodies);
  for (const mismatch of rederivation.mismatched) {
    problems.push(
      `fact ${mismatch.fact} (${mismatch.key}) reads ${JSON.stringify(mismatch.found)} at its JSON path but the run recorded ${JSON.stringify(mismatch.expected)}`,
    );
  }

  const facts = new FactStore();
  for (const fact of bundle.record.facts) {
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
  const rendered = renderMemo(bundle.record.sections, facts);
  const validation = validateGrounding(rendered.text, rendered.spans);
  if (!validation.ok) {
    problems.push(`${validation.untraced.length} figure(s) in the memo have no citation`);
  }
  if (rendered.text !== "") {
    const recorded = bundle.record.grounding;
    if (recorded.untraced !== validation.untraced.length) {
      problems.push(`grounding audit recorded ${recorded.untraced} untraced figures but the stored memo has ${validation.untraced.length}`);
    }
  }
  return {
    ok: problems.length === 0,
    runId: id,
    responses,
    facts: { recorded: bundle.record.factsHash, actual: actualFactsHash, ok: factsOk },
    rederivation,
    grounding: {
      ok: validation.ok,
      figures: validation.figures,
      traced: validation.traced,
      untraced: validation.untraced.length,
    },
    problems,
  };
}

export interface WatchState {
  tokens: Record<string, {
    lastRunId: string;
    bucket: string;
    score: number;
    priceUsd: number | null;
    mintAuthority: string | null | undefined;
    checkedAt: string;
  }>;
}

export async function readWatchState(dataDir: string): Promise<WatchState> {
  try {
    const raw = await readFile(join(dataDir, "watch-state.json"), "utf8");
    const parsed = JSON.parse(raw) as WatchState;
    return { tokens: parsed.tokens ?? {} };
  } catch {
    return { tokens: {} };
  }
}

export async function writeWatchState(dataDir: string, state: WatchState): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, "watch-state.json"), JSON.stringify(state, null, 2));
}

export interface AlertRecord {
  at: string;
  runId: string;
  mint: string;
  symbol: string;
  kind: string;
  message: string;
}

export async function appendAlert(dataDir: string, alert: AlertRecord): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await appendFile(join(dataDir, "alerts.jsonl"), JSON.stringify(alert) + "\n");
}

export async function readAlerts(dataDir: string, limit = 50): Promise<AlertRecord[]> {
  try {
    const raw = await readFile(join(dataDir, "alerts.jsonl"), "utf8");
    return raw
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as AlertRecord)
      .slice(-limit)
      .reverse();
  } catch {
    return [];
  }
}

export interface WatchlistConfig {
  intervalSeconds: number;
  priceMovePct: number;
  tokens: string[];
}

export async function readWatchlist(path: string): Promise<WatchlistConfig> {
  const raw = await readFile(path, "utf8");
  const parsed = JSON.parse(raw) as Partial<WatchlistConfig>;
  return {
    intervalSeconds: parsed.intervalSeconds && parsed.intervalSeconds >= 60 ? parsed.intervalSeconds : 300,
    priceMovePct: parsed.priceMovePct ?? 10,
    tokens: Array.isArray(parsed.tokens) ? parsed.tokens.filter((token) => typeof token === "string") : [],
  };
}

export type Provider = "coingecko" | "geckoterminal" | "solana-rpc";

export interface ResponseRecord {
  id: string;
  provider: Provider;
  method: "GET" | "POST";
  url: string;
  status: number;
  ok: boolean;
  fetchedAt: string;
  durationMs: number;
  sha256: string;
  bytes: number;
  attempts: number;
  fromCache: boolean;
  error?: string;
  bodyText: string;
}

export interface HttpMeta {
  id: string;
  provider: Provider;
  method: "GET" | "POST";
  url: string;
  status: number;
  ok: boolean;
  fetchedAt: string;
  durationMs: number;
  sha256: string;
  bytes: number;
  attempts: number;
  fromCache: boolean;
  error?: string;
}

export interface HttpResult<T = unknown> {
  meta: HttpMeta;
  json: T;
  bodyText: string;
}

export interface FactSource {
  requests: string[];
  path?: string;
  formula?: string;
  inputs?: string[];
}

export interface Fact {
  id: string;
  key: string;
  label: string;
  raw: number | string | boolean | null;
  display: string;
  unit?: string;
  provider: Provider | "derived";
  source: FactSource;
  verified: boolean;
}

export type Segment = string | { fact: string };

export interface KvRow {
  label: string;
  segs: Segment[];
}

export type Node =
  | { t: "h2"; text: string }
  | { t: "h3"; text: string }
  | { t: "p"; segs: Segment[] }
  | { t: "kv"; rows: KvRow[] }
  | { t: "ul"; items: Segment[][] }
  | { t: "table"; head: string[]; rows: Segment[][][] }
  | { t: "attribution" };

export interface Section {
  id: string;
  title: string;
  nodes: Node[];
}

export type CheckStatus = "pass" | "warn" | "fail" | "skipped";

export interface CheckResult {
  id: string;
  title: string;
  severity: "info" | "warn" | "high";
  status: CheckStatus;
  finding: Segment[];
  facts: string[];
  requests: string[];
}

export interface Verdict {
  score: number;
  bucket: "LOW" | "CAUTION" | "HIGH" | "SEVERE";
  facts: string[];
  failedHigh: number;
  failedWarn: number;
  warned: number;
  passed: number;
  skipped: number;
}

export interface UnverifiedItem {
  title: string;
  reason: string;
  requests: string[];
}

export interface TokenIdentity {
  input: string;
  kind: "mint" | "ticker" | "coingecko-id" | "solana-mint";
  coingeckoId: string | null;
  name: string;
  symbol: string;
  mint: string;
  listed: boolean | null;
}

export interface RunRecord {
  id: string;
  createdAt: string;
  durationMs: number;
  identity: TokenIdentity;
  verdict: Verdict;
  facts: Fact[];
  checks: CheckResult[];
  sections: Section[];
  requests: HttpMeta[];
  unverified: UnverifiedItem[];
  grounding: { figures: number; traced: number; untraced: number; ok: boolean };
  factsHash: string;
  narrative: { used: boolean; model: string | null; rejected: boolean; reason: string | null };
  sources: { provider: Provider; status: "ok" | "degraded" | "unavailable"; note: string }[];
  mode: "live" | "fixture";
}

export interface RunBundle {
  record: RunRecord;
  responses: Record<string, ResponseRecord>;
}

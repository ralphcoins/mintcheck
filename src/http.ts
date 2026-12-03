import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { HttpMeta, HttpResult, Provider, ResponseRecord } from "./types.ts";

export class SourceError extends Error {
  meta: HttpMeta | null;
  constructor(message: string, meta: HttpMeta | null = null) {
    super(message);
    this.name = "SourceError";
    this.meta = meta;
  }
}

export interface FixtureEntry {
  status: number;
  body: unknown;
  fetchedAt?: string;
}

export type FixtureMap = Record<string, FixtureEntry>;

export interface HttpClientOptions {
  cacheDir: string | null;
  minIntervalMs?: Partial<Record<Provider, number>>;
  maxAttempts?: number;
  cacheTtlMs?: Partial<Record<Provider, number>>;
  fixtures?: FixtureMap | null;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
}

const DEFAULT_INTERVAL: Record<Provider, number> = {
  coingecko: 1500,
  geckoterminal: 2200,
  "solana-rpc": 400,
};

const DEFAULT_TTL: Record<Provider, number> = {
  coingecko: 120_000,
  geckoterminal: 120_000,
  "solana-rpc": 30_000,
};

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export class HttpClient {
  #options: HttpClientOptions;
  #requests = new Map<string, ResponseRecord>();
  #order: string[] = [];
  #lastCall = new Map<Provider, number>();
  #fixtureIndex = 0;

  constructor(options: HttpClientOptions) {
    this.#options = options;
  }

  get requests(): ResponseRecord[] {
    return this.#order.map((id) => this.#requests.get(id)!).filter(Boolean);
  }

  get(id: string): ResponseRecord | undefined {
    return this.#requests.get(id);
  }

  async getJson<T = unknown>(
    provider: Provider,
    url: string,
    init: { ttlMs?: number; fixtureKey?: string } = {},
  ): Promise<HttpResult<T>> {
    return this.#json("GET", provider, url, null, init);
  }

  async postJson<T = unknown>(
    provider: Provider,
    url: string,
    body: unknown,
    init: { ttlMs?: number; fixtureKey?: string } = {},
  ): Promise<HttpResult<T>> {
    return this.#json("POST", provider, url, JSON.stringify(body), init);
  }

  async #json<T>(
    method: "GET" | "POST",
    provider: Provider,
    url: string,
    bodyText: string | null,
    init: { ttlMs?: number; fixtureKey?: string },
  ): Promise<HttpResult<T>> {
    const now = this.#options.now ?? Date.now;
    const ttl = init.ttlMs ?? this.#options.cacheTtlMs?.[provider] ?? DEFAULT_TTL[provider];

    if (this.#options.fixtures) {
      return this.#fromFixture<T>(provider, url, method, bodyText);
    }

    const cacheKey = sha256(`${provider}\n${method}\n${url}\n${bodyText ?? ""}`);
    if (this.#options.cacheDir && ttl > 0) {
      const cached = await this.#readCache(cacheKey);
      if (cached && now() - cached.storedAt <= ttl) {
        return this.#record<T>({
          provider,
          method,
          url,
          status: cached.meta.status,
          ok: true,
          fetchedAt: cached.meta.fetchedAt,
          durationMs: 0,
          attempts: 1,
          fromCache: true,
          bodyText: cached.bodyText,
        });
      }
    }

    await this.#waitTurn(provider, now);
    const started = now();
    let attempt = 0;
    let lastError: string | null = null;
    const maxAttempts = this.#options.maxAttempts ?? 4;
    while (attempt < maxAttempts) {
      attempt += 1;
      try {
        const response = await (this.#options.fetchImpl ?? fetch)(url, {
          method,
          headers:
            method === "POST"
              ? { accept: "application/json", "content-type": "application/json" }
              : { accept: "application/json" },
          body: method === "POST" ? (bodyText ?? "") : undefined,
          signal: AbortSignal.timeout(25_000),
        });
        const text = await response.text();
        if (response.ok) {
          const result = this.#record<T>({
            provider,
            method,
            url,
            status: response.status,
            ok: true,
            fetchedAt: new Date(now()).toISOString(),
            durationMs: now() - started,
            attempts: attempt,
            fromCache: false,
            bodyText: text,
          });
          if (this.#options.cacheDir && ttl > 0) {
            await this.#writeCache(cacheKey, result.meta.fetchedAt, result.meta.status, text, now());
          }
          return result;
        }
        lastError = `HTTP ${response.status}`;
        const retryable = response.status === 429 || response.status >= 500;
        if (!retryable || attempt >= maxAttempts) {
          const meta: HttpMeta = {
            id: this.#nextId(),
            provider,
            method,
            url,
            status: response.status,
            ok: false,
            fetchedAt: new Date(now()).toISOString(),
            durationMs: now() - started,
            sha256: sha256(text),
            bytes: Buffer.byteLength(text),
            attempts: attempt,
            fromCache: false,
            error: lastError,
          };
          this.#store(meta, text);
          throw new SourceError(`${provider} ${url} failed: HTTP ${response.status}`, meta);
        }
        const retryAfter = Number(response.headers.get("retry-after"));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(15_000, retryAfter * 1000)
          : Math.min(15_000, 800 * 2 ** attempt);
        await (this.#options.sleep ?? sleep)(waitMs);
      } catch (error) {
        if (error instanceof SourceError) throw error;
        lastError = error instanceof Error ? error.message : String(error);
        if (attempt >= maxAttempts) {
          const meta: HttpMeta = {
            id: this.#nextId(),
            provider,
            method,
            url,
            status: 0,
            ok: false,
            fetchedAt: new Date(now()).toISOString(),
            durationMs: now() - started,
            sha256: "",
            bytes: 0,
            attempts: attempt,
            fromCache: false,
            error: lastError,
          };
          this.#store(meta, "");
          throw new SourceError(`${provider} ${url} failed: ${lastError}`, meta);
        }
        await (this.#options.sleep ?? sleep)(Math.min(8_000, 600 * 2 ** attempt));
      }
    }
    throw new SourceError(`${provider} ${url} failed: ${lastError ?? "unknown error"}`);
  }

  #fromFixture<T>(provider: Provider, url: string, method: "GET" | "POST", bodyText: string | null): HttpResult<T> {
    const fixtures = this.#options.fixtures!;
    const composite = `${method} ${url} ${sha256(bodyText ?? "").slice(0, 16)}`;
    const entry = fixtures[composite] ?? fixtures[url] ?? fixtures[normalizeUrl(url)];
    if (!entry) {
      const meta: HttpMeta = {
        id: this.#nextId(),
        provider,
        method,
        url,
        status: 0,
        ok: false,
        fetchedAt: new Date().toISOString(),
        durationMs: 0,
        sha256: "",
        bytes: 0,
        attempts: 1,
        fromCache: false,
        error: "no fixture for url",
      };
      this.#store(meta, "");
      throw new SourceError(`no fixture recorded for ${url}`, meta);
    }
    const text = typeof entry.body === "string" ? entry.body : JSON.stringify(entry.body);
    const meta: HttpMeta = {
      id: this.#nextId(),
      provider,
      method,
      url,
      status: entry.status,
      ok: entry.status >= 200 && entry.status < 300,
      fetchedAt: entry.fetchedAt ?? "2026-12-03T00:00:00.000Z",
      durationMs: 0,
      sha256: sha256(text),
      bytes: Buffer.byteLength(text),
      attempts: 1,
      fromCache: false,
    };
    if (!meta.ok) {
      this.#store(meta, text);
      throw new SourceError(`fixture returned HTTP ${entry.status} for ${url}`, meta);
    }
    this.#store(meta, text);
    return { meta, json: JSON.parse(text) as T, bodyText: text };
  }

  #record<T>(input: {
    provider: Provider;
    method: "GET" | "POST";
    url: string;
    status: number;
    ok: boolean;
    fetchedAt: string;
    durationMs: number;
    attempts: number;
    fromCache: boolean;
    bodyText: string;
  }): HttpResult<T> {
    const meta: HttpMeta = {
      id: this.#nextId(),
      provider: input.provider,
      method: input.method,
      url: input.url,
      status: input.status,
      ok: input.ok,
      fetchedAt: input.fetchedAt,
      durationMs: input.durationMs,
      sha256: sha256(input.bodyText),
      bytes: Buffer.byteLength(input.bodyText),
      attempts: input.attempts,
      fromCache: input.fromCache,
    };
    this.#store(meta, input.bodyText);
    return { meta, json: JSON.parse(input.bodyText) as T, bodyText: input.bodyText };
  }

  #store(meta: HttpMeta, bodyText: string): void {
    this.#requests.set(meta.id, { ...meta, bodyText });
    this.#order.push(meta.id);
  }

  #nextId(): string {
    this.#fixtureIndex += 1;
    return `req_${String(this.#fixtureIndex).padStart(4, "0")}`;
  }

  async #waitTurn(provider: Provider, now: () => number): Promise<void> {
    const interval = this.#options.minIntervalMs?.[provider] ?? DEFAULT_INTERVAL[provider];
    const last = this.#lastCall.get(provider) ?? 0;
    const waitMs = last + interval - now();
    if (waitMs > 0) await (this.#options.sleep ?? sleep)(waitMs);
    this.#lastCall.set(provider, now());
  }

  async #readCache(key: string): Promise<{ meta: { status: number; fetchedAt: string }; bodyText: string; storedAt: number } | null> {
    try {
      const raw = await readFile(join(this.#options.cacheDir!, `${key}.json`), "utf8");
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  async #writeCache(key: string, fetchedAt: string, status: number, bodyText: string, storedAt: number): Promise<void> {
    const file = join(this.#options.cacheDir!, `${key}.json`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ meta: { status, fetchedAt }, bodyText, storedAt }));
  }
}

export function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete("x_cg_demo_api_key");
    parsed.searchParams.delete("x_cg_pro_api_key");
    return parsed.toString();
  } catch {
    return url;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

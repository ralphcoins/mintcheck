import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import type { Config } from "../src/config.ts";

export async function tempConfig(overrides: Record<string, string> = {}): Promise<Config> {
  const dir = await mkdtemp(join(tmpdir(), "mintcheck-test-"));
  return loadConfig({
    DATA_DIR: dir,
    COINGECKO_API_KEY: "",
    COINGECKO_THROTTLE_WAIT_MS: "0",
    OPENAI_API_KEY: "",
    ...overrides,
  } as NodeJS.ProcessEnv);
}

export type Fixtures = Record<string, { status: number; body: unknown; fetchedAt?: string }>;

export async function loadFixture(name: string): Promise<Fixtures> {
  const path = new URL(`./fixtures/${name}.json`, import.meta.url);
  const raw = await readFile(path, "utf8");
  return JSON.parse(raw) as Fixtures;
}

export async function writeFixture(name: string, fixtures: Fixtures): Promise<void> {
  const path = new URL(`./fixtures/${name}.json`, import.meta.url);
  await writeFile(path, JSON.stringify(fixtures, null, 1));
}

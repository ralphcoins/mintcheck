import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/server.ts";
import { tempConfig } from "./helpers.ts";

async function withServer(run: (base: string) => Promise<void>, dataDir?: string): Promise<void> {
  const config = await tempConfig(dataDir ? { DATA_DIR: dataDir } : {});
  const server = createApp(config);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("an unknown run answers 404 on both the page and the API", async () => {
  await withServer(async (base) => {
    const page = await fetch(`${base}/run/20261203T000000Z-nope-AbCdEf`);
    assert.equal(page.status, 404);
    const api = await fetch(`${base}/api/run/20261203T000000Z-nope-AbCdEf`);
    assert.equal(api.status, 404);
    const verify = await fetch(`${base}/api/verify/20261203T000000Z-nope-AbCdEf`);
    assert.equal(verify.status, 404);
  });
});

test("a malformed or empty POST body answers 400, never 500", async () => {
  await withServer(async (base) => {
    const broken = await fetch(`${base}/api/check`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{token: BONK",
    });
    assert.equal(broken.status, 400);
    const brokenPage = await fetch(`${base}/check`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "<html>not json</html>",
    });
    assert.equal(brokenPage.status, 400);
    const noToken = await fetch(`${base}/api/check`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: 42 }),
    });
    assert.equal(noToken.status, 400);
  });
});

test("a traversal-shaped run id answers 404 without touching the filesystem", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/run/${encodeURIComponent("../../etc/passwd")}`);
    assert.equal(response.status, 404);
  });
});

test("every documented route answers on the runs the repository ships", async () => {
  const run = "20261203T060237Z-bonk-DezXAZ";
  await withServer(async (base) => {
    const routes = [
      "/",
      "/runs",
      "/how",
      "/api",
      "/api/health",
      "/api/runs",
      `/run/${run}`,
      `/run/${run}/audit`,
      `/run/${run}/audit?verify=1`,
      `/run/${run}/evidence/req_0001`,
      `/api/run/${run}`,
      `/api/verify/${run}`,
    ];
    for (const route of routes) {
      const response = await fetch(`${base}${route}`);
      assert.equal(response.status, 200, `${route} should answer 200`);
    }
  }, "data");
});

test("the run index rebuilds from stored runs when index.json is absent", async () => {
  const { readIndex } = await import("../src/store.ts");
  const entries = await readIndex("data");
  assert.ok(entries.some((entry) => entry.id === "20261203T060237Z-bonk-DezXAZ"));
  assert.ok(entries.length >= 3, `expected the three shipped runs, got ${entries.length}`);
});

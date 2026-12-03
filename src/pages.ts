import { escapeHtml } from "./grounding.ts";
import type { CheckResult, Fact, HttpMeta, RunRecord, Verdict } from "./types.ts";
import type { RunIndexEntry } from "./store.ts";
import type { AlertRecord } from "./store.ts";

const BUCKET_CLASS: Record<Verdict["bucket"], string> = {
  LOW: "low",
  CAUTION: "caution",
  HIGH: "high",
  SEVERE: "severe",
};

function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

export function layout(input: { title: string; body: string; active?: string; wide?: boolean }): string {
  const nav = [
    ["Dashboard", "/", "dashboard"],
    ["Runs", "/runs", "runs"],
    ["API", "/api", "api"],
    ["How it works", "/how", "how"],
  ]
    .map(([label, href, key]) => `<a href="${href}" class="${input.active === key ? "on" : ""}">${label}</a>`)
    .join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(input.title)} · MintCheck</title>
<link rel="stylesheet" href="/assets/styles.css">
</head>
<body>
<header class="topbar">
  <a class="brand" href="/"><span class="mark">◆</span> MintCheck</a>
  <nav>${nav}</nav>
  <form class="quick" method="post" action="/check">
    <input name="token" placeholder="Ticker or mint" autocomplete="off" spellcheck="false" aria-label="Token ticker or mint">
    <button type="submit">Check</button>
  </form>
</header>
<main class="${input.wide ? "wide" : ""}">
${input.body}
</main>
<footer class="foot">
  <span>MintCheck runs read-only. No wallet, no key, no transaction, no funds.</span>
  <span>Data provided by <a href="https://www.coingecko.com" target="_blank" rel="noopener">Coingecko</a> · On-chain data provided by <a href="https://www.geckoterminal.com" target="_blank" rel="noopener">GeckoTerminal</a></span>
</footer>
<script src="/assets/app.js" defer></script>
</body>
</html>`;
}

export function badge(record: { verdict: Verdict }): string {
  return `<span class="badge ${BUCKET_CLASS[record.verdict.bucket]}">${record.verdict.bucket} · ${record.verdict.score}</span>`;
}

export function dashboardPage(input: {
  runs: RunIndexEntry[];
  alerts: AlertRecord[];
  watchlist: string[];
  plan: string;
  authenticated: boolean;
}): string {
  const latest = input.runs[0];
  const rows = input.runs
    .slice(0, 12)
    .map(
      (run) => `<tr>
      <td><a href="/run/${run.id}">${escapeHtml(run.name)} <span class="muted">${escapeHtml(run.symbol)}</span></a></td>
      <td><span class="badge ${run.bucket.toLowerCase()}">${run.bucket} · ${run.score}</span></td>
      <td class="mono muted">${escapeHtml(run.id.slice(0, 15))}</td>
      <td class="mono muted">${escapeHtml(run.mode)}</td>
    </tr>`,
    )
    .join("");
  const alertRows = input.alerts
    .slice(0, 6)
    .map(
      (alert) => `<li><span class="mono muted">${escapeHtml(alert.at.replace("T", " ").replace(/\..*$/, " UTC"))}</span>
      <strong>${escapeHtml(alert.symbol)}</strong> ${escapeHtml(alert.message)}
      <a href="/run/${alert.runId}">memo</a></li>`,
    )
    .join("");
  const watchCards = input.watchlist
    .map((token) => {
      const run = input.runs.find((entry) => entry.symbol.toUpperCase() === token.toUpperCase() || entry.mint === token);
      if (!run) {
        return `<a class="card watch" href="#" data-check="${escapeHtml(token)}">
          <div class="row"><strong>${escapeHtml(token)}</strong><span class="badge none">unchecked</span></div>
          <p class="muted small">Not checked yet. Open a check to create the first memo.</p>
        </a>`;
      }
      return `<a class="card watch" href="/run/${run.id}">
        <div class="row"><strong>${escapeHtml(run.name)}</strong><span class="badge ${run.bucket.toLowerCase()}">${run.bucket} · ${run.score}</span></div>
        <p class="muted small mono">${escapeHtml(run.symbol)} · ${escapeHtml(run.mint.slice(0, 4))}…${escapeHtml(run.mint.slice(-4))}</p>
      </a>`;
    })
    .join("");
  const emptyState = input.runs.length === 0
    ? `<div class="notice good"><strong>No runs stored yet.</strong> Run a check above, or from a terminal:
      <span class="mono">npm run check -- BONK</span> then <span class="mono">npm start</span>.</div>`
    : "";
  return layout({
    title: "Grounded due diligence for Solana tokens",
    active: "dashboard",
    body: `<section class="hero">
    <div>
      <h1>Due diligence on a Solana token, with every figure traced to the response behind it.</h1>
      <p class="lede">Give MintCheck a ticker or a mint. It resolves the canonical token through Coingecko, reads the
      market, the DEX pools and the mint account on Solana, reconciles them against each other, and writes a memo where
      each number is a citation — down to the JSON path, the fetch time and the response hash.</p>
      <form class="big" method="post" action="/check">
        <input name="token" placeholder="BONK, JUP, or a mint address" aria-label="Token ticker or mint">
        <button type="submit">Run a check</button>
      </form>
      <p class="muted small">Read-only: no wallet, no key, no transaction. A run usually takes half a minute to a minute on the public API.</p>
    </div>
    <aside class="panel status">
      <h2>Sources</h2>
      <div class="source"><span class="dot ok"></span> Coingecko <span class="muted mono">${escapeHtml(input.plan)}</span></div>
      <div class="source"><span class="dot ok"></span> GeckoTerminal <span class="muted mono">onchain</span></div>
      <div class="source"><span class="dot ok"></span> Solana RPC <span class="muted mono">read-only</span></div>
      <p class="muted small">${input.authenticated ? "Keyed API access is configured." : "No API key configured: every call here ran on the public tier."}</p>
      ${latest ? `<p class="muted small">Latest run <span class="mono">${escapeHtml(latest.id.slice(0, 15))}</span></p>` : ""}
    </aside>
  </section>
  ${emptyState}
  <section>
    <div class="section-head"><h2>Watchlist</h2><span class="muted small">the daemon re-checks these and only alerts on a change</span></div>
    <div class="grid">${watchCards || '<p class="muted">No watchlist configured.</p>'}</div>
  </section>
  <section>
    <div class="section-head"><h2>Recent checks</h2><a class="small" href="/runs">all runs</a></div>
    <table class="list">
      <thead><tr><th>Token</th><th>Verdict</th><th>Run</th><th>Mode</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="4" class="muted">No runs yet. Check a token above.</td></tr>'}</tbody>
    </table>
  </section>
  <section>
    <div class="section-head"><h2>Alerts</h2><span class="muted small">change-only, written by the watch daemon</span></div>
    <ul class="alerts">${alertRows || '<li class="muted">No alerts recorded.</li>'}</ul>
  </section>
  <section class="explain">
    <h2>What it checks</h2>
    <ol class="checks-list">
      <li><strong>Identity.</strong> The canonical Coingecko coin and its Solana mint, plus every other coin using the same ticker.</li>
      <li><strong>Market.</strong> Price, market cap, dilution, turnover and drawdown from Coingecko's market data.</li>
      <li><strong>Liquidity.</strong> Aggregate Solana pool reserves and the deepest pools from GeckoTerminal, with the gap to the market price.</li>
      <li><strong>Onchain.</strong> Mint authority, freeze authority, Token-2022 extensions and supply, read from the mint account, reconciled with Coingecko's supply.</li>
      <li><strong>Comparables.</strong> The same category's median market cap and day change, and the three nearest peers.</li>
    </ol>
  </section>`,
  });
}

export function memoPage(input: { record: RunRecord; rendered: string }): string {
  const record = input.record;
  const requests = record.requests.map((request) => requestRow(record.id, request));
  const facts = record.facts.map((fact) => factRow(fact));
  const payload = {
    facts: record.facts,
    requests: record.requests,
  };
  return layout({
    title: `${record.identity.name} due diligence`,
    active: "dashboard",
    wide: true,
    body: `<div class="memo-head">
    <div>
      <p class="crumb"><a href="/">Dashboard</a> / run <span class="mono">${escapeHtml(record.id.slice(0, 15))}</span></p>
      <h1>${escapeHtml(record.identity.name)} <span class="muted">${escapeHtml(record.identity.symbol)}</span></h1>
      <p class="mono small muted">${escapeHtml(record.identity.mint)}</p>
    </div>
    <div class="memo-meta">
      ${badge(record)}
      <a class="button ghost" href="/run/${record.id}/audit">Audit trail</a>
    </div>
  </div>
  <div class="run-strip">
    <span>Run <span class="mono">${escapeHtml(record.id)}</span></span>
    <span>${escapeHtml(record.createdAt.replace("T", " ").replace(/\..*$/, " UTC"))}</span>
    <span>${record.durationMs} ms</span>
    <span>${escapeHtml(record.mode)} mode</span>
    <span class="grounding-ok">Grounding: ${record.grounding.figures} figures, ${record.grounding.traced} traced, ${record.grounding.untraced} untraced</span>
  </div>
  <div class="split">
    <div class="memo-wrap">${input.rendered}</div>
    <aside class="evidence" id="evidence">
      <div class="section-head"><h2>Citations</h2><span class="muted small">${record.facts.length} facts</span></div>
      <p class="muted small">Click any figure in the memo to see the response that produced it. Every request below is stored with its hash, so the memo can be verified without trusting it.</p>
      <ol class="facts">${facts}</ol>
      <div class="section-head"><h2>Requests</h2><span class="muted small">${record.requests.length}</span></div>
      <ul class="requests">${requests}</ul>
    </aside>
  </div>
  <div class="drawer" id="drawer" hidden>
    <div class="drawer-inner">
      <button class="close" id="drawer-close" aria-label="Close">×</button>
      <div id="drawer-body"></div>
    </div>
  </div>
  <script type="application/json" id="run-data">${safeJson(payload)}</script>
  <script>window.__RUN_ID__ = ${JSON.stringify(record.id)};</script>`,
  });
}

function factRow(fact: Fact): string {
  return `<li id="${fact.id}"><span class="cite">${ordinal(fact)}</span> <span class="mono small">${escapeHtml(fact.label)}</span> = <strong>${escapeHtml(fact.display)}</strong> <span class="muted small">${escapeHtml(providerLabel(fact.provider))}</span></li>`;
}

function ordinal(fact: Fact): number {
  return Number(fact.id.replace("f", ""));
}

function requestRow(runId: string, request: HttpMeta): string {
  const path = request.url.replace(/^https?:\/\/[^/]+/, "");
  return `<li>
    <span class="mono small">${escapeHtml(request.id)}</span>
    <span class="badge ${request.ok ? "low" : "high"}">${request.status || "err"}</span>
    <span class="mono small">${escapeHtml(path.length > 64 ? path.slice(0, 64) + "…" : path)}</span>
    <span class="muted small">${escapeHtml(providerLabel(request.provider))} · ${escapeHtml(request.fetchedAt.replace("T", " ").replace(/\..*$/, "Z"))} · ${request.bytes} B${request.fromCache ? " · cache" : ""}</span>
    <a class="small" href="/run/${runId}/evidence/${request.id}">raw</a>
  </li>`;
}

export function providerLabel(provider: string): string {
  if (provider === "coingecko") return "Coingecko";
  if (provider === "geckoterminal") return "GeckoTerminal";
  if (provider === "solana-rpc") return "Solana RPC";
  return "derived";
}

export function auditPage(input: {
  record: RunRecord;
  verification: {
    ok: boolean;
    responses: { id: string; url: string; expected: string; actual: string; ok: boolean }[];
    facts: { recorded: string; actual: string; ok: boolean };
    rederivation: { checked: number; matched: number; notRederivable: number; mismatched: { fact: string; key: string }[] };
    grounding: { ok: boolean; figures: number; traced: number; untraced: number };
    problems: string[];
  } | null;
}): string {
  const record = input.record;
  const verifiedCount = input.verification ? input.verification.responses.filter((entry) => entry.ok).length : 0;
  const requestRows = record.requests
    .map(
      (request) => `<tr>
      <td class="mono">${escapeHtml(request.id)}</td>
      <td>${escapeHtml(providerLabel(request.provider))}</td>
      <td><span class="badge ${request.ok ? "low" : "high"}">${request.status || "err"}</span></td>
      <td class="mono small break">${escapeHtml(request.url)}</td>
      <td class="mono small">${escapeHtml(request.fetchedAt.replace("T", " ").replace(/\..*$/, "Z"))}</td>
      <td class="mono small">${request.attempts}</td>
      <td class="mono small break">${escapeHtml(request.sha256.slice(0, 16))}…</td>
      <td><a class="small" href="/run/${record.id}/evidence/${request.id}">raw</a></td>
    </tr>`,
    )
    .join("");
  const factRows = record.facts
    .map(
      (fact) => `<tr>
      <td class="mono">${ordinal(fact)}</td>
      <td class="mono small">${escapeHtml(fact.key)}</td>
      <td>${escapeHtml(fact.label)}</td>
      <td class="mono">${escapeHtml(fact.display)}</td>
      <td>${escapeHtml(providerLabel(fact.provider))}</td>
      <td class="mono small break">${escapeHtml(fact.source.requests.join(", ") || "—")}</td>
      <td class="mono small break">${escapeHtml(fact.source.path ?? fact.source.formula ?? "")}</td>
    </tr>`,
    )
    .join("");
  const checkRows = record.checks
    .map(
      (check) => `<tr>
      <td>${escapeHtml(check.title)}</td>
      <td><span class="badge ${statusClass(check)}">${escapeHtml(check.status)}</span></td>
      <td class="small muted">${escapeHtml(check.severity)}</td>
      <td class="mono small break">${escapeHtml(check.requests.join(", ") || "—")}</td>
    </tr>`,
    )
    .join("");
  const verification = input.verification;
  return layout({
    title: `Audit trail ${record.id}`,
    active: "runs",
    wide: true,
    body: `<p class="crumb"><a href="/">Dashboard</a> / <a href="/run/${record.id}">memo</a> / audit</p>
  <h1>Audit trail</h1>
  <p class="lede">Run <span class="mono">${escapeHtml(record.id)}</span>. This page is the proof behind the memo: every request, every fact and the hash of every response body.</p>
  <div class="cards">
    <div class="card"><span class="muted small">Figures in memo</span><strong class="big">${record.grounding.figures}</strong></div>
    <div class="card"><span class="muted small">Traced to a response</span><strong class="big">${record.grounding.traced}</strong></div>
    <div class="card"><span class="muted small">Untraced</span><strong class="big">${record.grounding.untraced}</strong></div>
    <div class="card"><span class="muted small">Responses hash-verified</span><strong class="big">${verification ? `${verifiedCount}/${verification.responses.length}` : "not run"}</strong></div>
    <div class="card"><span class="muted small">Source figures re-derived from JSON</span><strong class="big">${verification ? `${verification.rederivation.matched}/${verification.rederivation.checked}` : "not run"}</strong></div>
  </div>
  ${
    verification
      ? `<div class="notice ${verification.ok ? "good" : "bad"}">
      <strong>${verification.ok ? "Verification passed." : "Verification failed."}</strong>
      ${verification.problems.length > 0 ? `<ul>${verification.problems.map((problem) => `<li>${escapeHtml(problem)}</li>`).join("")}</ul>` : `<span>Stored responses match their recorded SHA-256 hashes, every source figure equals the value at its JSON path, the facts block matches its recorded hash (${verification.rederivation.notRederivable} computed values are covered by that hash), and every figure in the memo is traced.</span>`}
    </div>`
      : `<p><a class="button" href="/run/${record.id}/audit?verify=1">Re-verify hashes and grounding</a> <span class="muted small">recomputes the SHA-256 of every stored response and re-runs the grounding validator on the stored memo</span></p>`
  }
  <p class="muted small">Outside the memo: run id, timestamps, durations and request counts are generated by the agent, not read from an API, and are listed here for inspection.</p>
  <h2>Requests</h2>
  <div class="table-wrap"><table class="list">
    <thead><tr><th>Id</th><th>Source</th><th>Status</th><th>URL</th><th>Fetched</th><th>Tries</th><th>SHA-256</th><th></th></tr></thead>
    <tbody>${requestRows}</tbody>
  </table></div>
  <h2>Facts</h2>
  <div class="table-wrap"><table class="list">
    <thead><tr><th>#</th><th>Key</th><th>Label</th><th>Value</th><th>Source</th><th>Request</th><th>Path or formula</th></tr></thead>
    <tbody>${factRows}</tbody>
  </table></div>
  <h2>Checks</h2>
  <div class="table-wrap"><table class="list">
    <thead><tr><th>Check</th><th>Result</th><th>Severity</th><th>Requests</th></tr></thead>
    <tbody>${checkRows}</tbody>
  </table></div>
  <h2>Sources</h2>
  <ul class="alerts">${record.sources.map((source) => `<li><strong>${escapeHtml(providerLabel(source.provider))}</strong> <span class="badge ${source.status === "ok" ? "low" : source.status === "degraded" ? "caution" : "high"}">${source.status}</span> ${escapeHtml(source.note)}</li>`).join("")}</ul>`,
  });
}

function statusClass(check: CheckResult): string {
  if (check.status === "pass") return "low";
  if (check.status === "warn") return "caution";
  if (check.status === "fail") return "high";
  return "none";
}

export function runsPage(input: { runs: RunIndexEntry[] }): string {
  const rows = input.runs
    .map(
      (run) => `<tr>
      <td><a href="/run/${run.id}">${escapeHtml(run.name)} <span class="muted">${escapeHtml(run.symbol)}</span></a></td>
      <td><span class="badge ${run.bucket.toLowerCase()}">${run.bucket} · ${run.score}</span></td>
      <td class="mono small muted">${escapeHtml(run.id)}</td>
      <td class="mono small muted">${escapeHtml(run.createdAt.replace("T", " ").replace(/\..*$/, " UTC"))}</td>
      <td class="mono small muted">${escapeHtml(run.mode)}</td>
      <td><a class="small" href="/run/${run.id}/audit">audit</a></td>
    </tr>`,
    )
    .join("");
  return layout({
    title: "Runs",
    active: "runs",
    body: `<h1>Runs</h1>
    <p class="lede">Every check the agent has made, newest first. A run is immutable once written: the memo, its facts and the raw responses stay in <span class="mono">data/runs/</span>.</p>
    <table class="list">
      <thead><tr><th>Token</th><th>Verdict</th><th>Run id</th><th>Created</th><th>Mode</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="muted">No runs yet.</td></tr>'}</tbody>
    </table>`,
  });
}

export function apiPage(): string {
  const endpoints = [
    ["GET", "/api/health", "Source configuration and the latest run id."],
    ["GET", "/api/runs", "The run index, newest first."],
    ["GET", "/api/run/:id", "The full run record: facts, checks, requests, grounding audit."],
    ["GET", "/api/verify/:id", "Recompute response hashes and re-validate the memo grounding."],
    ["POST", "/api/check", "Body {\"token\": \"BONK\"} runs a live check and returns the run record."],
  ];
  return layout({
    title: "API",
    active: "api",
    body: `<h1>API</h1>
    <p class="lede">The agent is a plain HTTP service; the UI is one of its clients. Nothing here needs an SDK.</p>
    <table class="list">
      <thead><tr><th>Method</th><th>Path</th><th>What it returns</th></tr></thead>
      <tbody>${endpoints.map(([method, path, text]) => `<tr><td class="mono">${method}</td><td class="mono">${path}</td><td class="muted">${escapeHtml(text)}</td></tr>`).join("")}</tbody>
    </table>
    <h2>Grounding, mechanically</h2>
    <p>Model output is assembled from fact tokens, not free text. A fact is <span class="mono">{id, label, value, provider, source:{requests, path|formula}}</span>. The renderer substitutes each token and records the character span; the validator fails the run when any digit in the memo falls outside a span. The run is refused, not published. That is why the untraced count is always zero in a stored run.</p>
    <pre class="code">npm run check -- BONK      # one memo, printed
npm run verify -- &lt;run id&gt;  # hashes + grounding from disk
npm run watch -- --cycles 2 # the daemon</pre>`,
  });
}

export function howPage(): string {
  return layout({
    title: "How it works",
    active: "how",
    body: `<h1>How it works</h1>
    <p class="lede">MintCheck is an agent that runs a fixed, auditable procedure over live data. The model is optional; the procedure is not.</p>
    <h2>The procedure</h2>
    <ol class="checks-list">
      <li><strong>Resolve.</strong> A ticker goes to Coingecko search, then to the coin's <span class="mono">platforms.solana</span>; a mint goes straight to <span class="mono">/coins/solana/contract/{addr}</span>. The mint address, not the ticker, is the identity.</li>
      <li><strong>Gather.</strong> Coingecko market data, GeckoTerminal pools, and the Solana mint account over a public RPC. Every request is recorded with its URL, status, fetch time and SHA-256.</li>
      <li><strong>Reconcile.</strong> Supply is compared between Coingecko and the chain; the deepest pool price is compared with the market price; reserves are compared with market cap; the ticker is compared against every other coin using it.</li>
      <li><strong>Judge.</strong> Twelve deterministic checks produce the score. Each check cites the facts it used; each fact cites the request it came from.</li>
      <li><strong>Write.</strong> The memo is composed from fact tokens only. A run whose text contains a digit outside a fact span is refused.</li>
      <li><strong>Watch.</strong> The daemon repeats the procedure on a list, keeps state and alerts only when the verdict, a high-severity flag or the price actually changes.</li>
    </ol>
    <h2>Failure is a result</h2>
    <p>When a source fails, the check that needed it becomes <em>not verified</em> and the reason is listed in the memo. Nothing is interpolated, carried over from an earlier run, or guessed. The predictor is the record, not the prose.</p>
    <h2>What it does not do</h2>
    <p>It does not trade, sign, hold a key, or touch mainnet state. It reads. It does not tell you the price will go up; it tells you what the data says about the token's structure and the gaps in the data.</p>
    <p>Not financial advice.</p>`,
  });
}

export function errorPage(message: string): string {
  return layout({
    title: "Check failed",
    body: `<h1>That check did not run</h1>
    <p class="notice bad">${escapeHtml(message)}</p>
    <p><a class="button" href="/">Back to the dashboard</a></p>`,
  });
}

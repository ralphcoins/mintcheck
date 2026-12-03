import type { FactStore } from "./facts.ts";
import type { CheckResult, Node, Section, Segment, Verdict } from "./types.ts";
import type { AnalysisContext } from "./analyze.ts";
import { assertDigitFree, escapeHtml, renderSegment } from "./grounding.ts";
import type { Rendered } from "./grounding.ts";

const BUCKET_TEXT: Record<Verdict["bucket"], string> = {
  LOW: "low data risk",
  CAUTION: "caution",
  HIGH: "high risk",
  SEVERE: "severe risk",
};

class Builder {
  text = "";
  html = "";
  spans: { start: number; end: number; fact: string }[] = [];

  #separate(): void {
    if (this.text.length > 0) {
      this.text += "\n";
      this.html += "\n";
    }
  }

  node(node: Node, facts: FactStore): void {
    this.#separate();
    if (node.t === "h2") {
      assertDigitFree(node.text, "heading");
      this.text += node.text;
      this.html += `<h2>${escapeHtml(node.text)}</h2>`;
      return;
    }
    if (node.t === "h3") {
      assertDigitFree(node.text, "heading");
      this.text += node.text;
      this.html += `<h3>${escapeHtml(node.text)}</h3>`;
      return;
    }
    if (node.t === "p") {
      this.text += "";
      this.html += "<p>";
      renderSegment(node.segs, facts, this);
      this.html += "</p>";
      return;
    }
    if (node.t === "ul") {
      this.html += "<ul>";
      node.items.forEach((item, index) => {
        if (index > 0) {
          this.text += "\n";
        }
        this.text += "- ";
        this.html += "<li>";
        renderSegment(item, facts, this);
        this.html += "</li>";
      });
      this.html += "</ul>";
      return;
    }
    if (node.t === "kv") {
      this.html += '<dl class="kv">';
      node.rows.forEach((row, index) => {
        assertDigitFree(row.label, "label");
        if (index > 0) this.text += "\n";
        this.text += row.label + ": ";
        this.html += `<dt>${escapeHtml(row.label)}</dt><dd>`;
        renderSegment(row.segs, facts, this);
        this.html += "</dd>";
      });
      this.html += "</dl>";
      return;
    }
    if (node.t === "table") {
      node.head.forEach((cell) => assertDigitFree(cell, "table heading"));
      this.html += '<div class="table-wrap"><table><thead><tr>';
      node.head.forEach((cell) => {
        this.html += `<th>${escapeHtml(cell)}</th>`;
      });
      this.html += "</tr></thead><tbody>";
      node.rows.forEach((row, rowIndex) => {
        if (rowIndex > 0) this.text += "\n";
        this.html += "<tr>";
        row.forEach((cell, cellIndex) => {
          if (cellIndex > 0) this.text += " | ";
          this.html += "<td>";
          renderSegment(cell, facts, this);
          this.html += "</td>";
        });
        this.html += "</tr>";
      });
      this.html += "</tbody></table></div>";
      return;
    }
    if (node.t === "attribution") {
      const line = "Data provided by Coingecko. On-chain data provided by GeckoTerminal.";
      this.text += line;
      this.html +=
        '<p class="attribution">Data provided by <a href="https://www.coingecko.com" target="_blank" rel="noopener">Coingecko</a>. ' +
        'On-chain data provided by <a href="https://www.geckoterminal.com" target="_blank" rel="noopener">GeckoTerminal</a>.</p>';
      return;
    }
  }
}

export function renderMemo(sections: Section[], facts: FactStore): Rendered {
  const builder = new Builder();
  for (const section of sections) {
    builder.node({ t: "h2", text: section.title }, facts);
    for (const node of section.nodes) builder.node(node, facts);
  }
  return {
    text: builder.text,
    html: `<article class="memo">${builder.html}</article>`,
    spans: builder.spans,
    figures: 0,
  };
}

function has(facts: FactStore, key: string): boolean {
  return facts.has(key);
}

function tok(facts: FactStore, key: string): Segment {
  return { fact: facts.must(key).id };
}

export function buildSections(ctx: AnalysisContext, checks: CheckResult[], verdict: Verdict): Section[] {
  const facts = ctx.facts;
  const sections: Section[] = [];

  const verdictNodes: Node[] = [];
  verdictNodes.push({
    t: "p",
    segs: [
      tok(facts, "token.name"),
      " (",
      tok(facts, "token.symbol"),
      ") scores ",
      tok(facts, "verdict.score"),
      " out of ",
      tok(facts, "policy.max_score"),
      " on MintCheck's safety checklist, where higher is safer: ",
      BUCKET_TEXT[verdict.bucket],
      ".",
    ],
  });
  verdictNodes.push({
    t: "p",
    segs: [
      "Checks run: ",
      tok(facts, "verdict.total"),
      " · passed ",
      tok(facts, "verdict.passed"),
      " · failed ",
      tok(facts, "verdict.failed"),
      " · warned ",
      tok(facts, "verdict.warned"),
      " · unverified ",
      tok(facts, "verdict.skipped"),
      " · coverage ",
      tok(facts, "verdict.coverage"),
      ".",
    ],
  });
  if (verdict.skipped > 0) {
    verdictNodes.push({
      t: "p",
      segs: [
        tok(facts, "verdict.verified"),
        " of ",
        tok(facts, "verdict.total"),
        " checks were verified in this run. An unverified check is a gap, not a pass, and the score is capped when coverage falls below the threshold in the audit: each gap is listed with its reason at the end of the memo.",
      ],
    });
  }
  if (verdict.failedHigh > 0) {
    verdictNodes.push({
      t: "p",
      segs: ["At least one high-severity check failed. Those findings are deal-breakers until they are resolved, not talking points."],
    });
  } else if (verdict.failedWarn + verdict.warned === 0) {
    verdictNodes.push({
      t: "p",
      segs: ["No check failed or warned. That is a statement about the data, not a promise about the price."],
    });
  }
  verdictNodes.push({
    t: "p",
    segs: [
      "MintCheck checks the token, not the market's mood: it is a checklist over live data and not investment advice. A clean score means the data raised no flags, not that the token is safe.",
    ],
  });
  sections.push({ id: "verdict", title: "Verdict", nodes: verdictNodes });

  const identityRows = [];
  if (has(facts, "token.coingecko_id")) identityRows.push({ label: "Coingecko id", segs: [tok(facts, "token.coingecko_id")] });
  identityRows.push({ label: "Solana mint", segs: [tok(facts, "token.mint")] });
  if (has(facts, "token.chains")) {
    identityRows.push({ label: "Coingecko platform keys", segs: [tok(facts, "token.chains")] });
  }
  if (has(facts, "token.rank")) {
    identityRows.push({ label: "Market cap rank", segs: [tok(facts, "token.rank")] });
  }
  if (ctx.comparables && has(facts, "cmp.category")) {
    identityRows.push({ label: "Category", segs: [tok(facts, "cmp.category")] });
  }
  const identityNodes: Node[] = [{ t: "kv", rows: identityRows }];
  identityNodes.push({
    t: "p",
    segs: [
      "Resolved from ",
      tok(facts, "identity.input"),
      ". The mint address is the identity that matters: tickers are not unique and anyone can create a token with any symbol.",
    ],
  });
  if (has(facts, "identity.symbol_collisions")) {
    const collisionSegs: Segment[] = [
      "Coins sharing the ",
      tok(facts, "token.symbol"),
      " ticker in Coingecko: ",
      tok(facts, "identity.symbol_collisions"),
    ];
    if (has(facts, "identity.symbol_collision_names")) {
      collisionSegs.push(" — ", tok(facts, "identity.symbol_collision_names"));
    }
    collisionSegs.push(". Always compare the mint before buying anything.");
    identityNodes.push({ t: "p", segs: collisionSegs });
  }
  sections.push({ id: "identity", title: "What this token is", nodes: identityNodes });

  const marketRows: { label: string; segs: Segment[] }[] = [];
  const push = (label: string, key: string, suffix?: string): void => {
    if (!has(facts, key)) return;
    const segs: Segment[] = [tok(facts, key)];
    if (suffix) segs.push(suffix);
    marketRows.push({ label, segs });
  };
  if (ctx.coingecko) {
    push("Price", "cg.price");
    push("Day change", "cg.change_24h");
    push("Week change", "cg.change_7d");
    push("Market cap", "cg.market_cap");
    push("Fully diluted value", "cg.fdv");
    push("Day volume", "cg.volume_24h");
    push("Circulating supply", "cg.circulating_supply", " tokens");
    push("Total supply", "cg.total_supply", " tokens");
    push("Max supply", "cg.max_supply", " tokens");
    push("Drawdown from all-time high", "cg.ath_change");
    push("Coingecko last updated", "cg.last_updated");
  } else {
    push("Price", "gt.price");
    push("Fully diluted value", "gt.fdv");
    push("Day volume", "gt.volume_24h");
  }
  const marketNodes: Node[] = [];
  if (!ctx.coingecko) {
    marketNodes.push({
      t: "p",
      segs: [
        ctx.identity.listed === null
          ? "Coingecko did not answer in this run, so these figures are GeckoTerminal onchain data for the Solana pools that trade it."
          : "Coingecko does not index this mint in its spot markets, so these figures are GeckoTerminal onchain data for the Solana pools that trade it.",
      ],
    });
  }
  marketNodes.push({ t: "kv", rows: marketRows });
  sections.push({ id: "market", title: "Market", nodes: marketNodes });

  const liquidityNodes: Node[] = [];
  if (ctx.geckoTerminal && has(facts, "gt.reserve")) {
    const segs: Segment[] = [];
    if (has(facts, "gt.pool_count")) {
      segs.push("Solana pools indexed by GeckoTerminal: ", tok(facts, "gt.pool_count"), ". ");
      segs.push("Aggregate liquidity attributed to this token across them is ");
    } else {
      segs.push("Aggregate liquidity attributed to this token is ");
    }
    segs.push(tok(facts, "gt.reserve"));
    if (has(facts, "derived.liquidity_ratio")) {
      segs.push(", which is ", tok(facts, "derived.liquidity_ratio"), " of market value");
    }
    segs.push(". ");
    if (has(facts, "gt.volume_24h")) segs.push("DEX volume over the last day was ", tok(facts, "gt.volume_24h"), ". ");
    if (has(facts, "derived.price_divergence")) {
      segs.push("The deepest pool price sits ", tok(facts, "derived.price_divergence"), " away from Coingecko's market price.");
    }
    liquidityNodes.push({ t: "p", segs });
  } else {
    liquidityNodes.push({
      t: "p",
      segs: ["No DEX pool data was returned for this mint in this run, so Solana liquidity is not verified here."],
    });
  }
  const poolRows: Segment[][][] = [];
  for (let index = 0; index < 3; index += 1) {
    if (!has(facts, `pool_${index}_name`)) continue;
    const row: Segment[][] = [[tok(facts, `pool_${index}_name`)]];
    row.push([has(facts, `pool_${index}_dex`) ? tok(facts, `pool_${index}_dex`) : "not verified"]);
    row.push([has(facts, `pool_${index}_reserve`) ? tok(facts, `pool_${index}_reserve`) : "not verified"]);
    row.push([has(facts, `pool_${index}_volume`) ? tok(facts, `pool_${index}_volume`) : "not verified"]);
    row.push([has(facts, `pool_${index}_price`) ? tok(facts, `pool_${index}_price`) : "not verified"]);
    poolRows.push(row);
  }
  if (has(facts, "gt.pools_excluded")) {
    liquidityNodes.push({
      t: "p",
      segs: [
        "Pools left out of this table: ",
        tok(facts, "gt.pools_excluded"),
        ". Their reported reserves exceed twice this token's aggregate liquidity, which usually means the pool is misreporting its reserves; treat that disagreement as a diligence signal rather than trusting either number.",
      ],
    });
  }
  if (poolRows.length > 0) {
    liquidityNodes.push({
      t: "table",
      head: ["Pool", "Venue", "Pool TVL", "Day volume", "Price"],
      rows: poolRows,
    });
  }
  sections.push({ id: "liquidity", title: "Solana liquidity", nodes: liquidityNodes });

  const onchainNodes: Node[] = [];
  if (ctx.onchain) {
    const rows: { label: string; segs: Segment[] }[] = [];
    const addRow = (label: string, key: string): void => {
      if (has(facts, key)) rows.push({ label, segs: [tok(facts, key)] });
    };
    addRow("Token program", "rpc.program");
    addRow("Token program id", "rpc.program_id");
    addRow("Mint decimals", "rpc.decimals");
    addRow("Mint authority", "rpc.mint_authority");
    addRow("Freeze authority", "rpc.freeze_authority");
    addRow("Onchain supply", "rpc.supply");
    addRow("Supply comparison basis", "supply.basis");
    addRow("Onchain against reported supply", "rpc.supply_delta");
    addRow("Largest accounts share", "rpc.top10_share");
    addRow("Largest accounts sampled", "rpc.holder_sample");
    onchainNodes.push({ t: "kv", rows });
    onchainNodes.push({
      t: "p",
      segs: [
        "These are read straight from the mint account on Solana mainnet, read-only, through a public RPC endpoint. No wallet, key or transaction is involved.",
      ],
    });
    onchainNodes.push({ t: "h3", text: "Supply and holders" });
    const holderRows: { label: string; segs: Segment[] }[] = [];
    const addHolder = (label: string, key: string): void => {
      if (has(facts, key)) holderRows.push({ label, segs: [tok(facts, key)] });
    };
    addHolder("Holders indexed", "gt.holders");
    addHolder("Top-ten holders' share", "gt.top10_share");
    addHolder("Holder data as of", "gt.holders_updated");
    addHolder("Developer holdings", "gt.dev_holding");
    addHolder("GeckoTerminal token score", "gt.score");
    addHolder("Honeypot flag", "gt.honeypot");
    addHolder("Mint authority (GeckoTerminal)", "gt.mint_authority_flag");
    addHolder("Freeze authority (GeckoTerminal)", "gt.freeze_authority_flag");
    if (holderRows.length > 0) onchainNodes.push({ t: "kv", rows: holderRows });
  } else {
    onchainNodes.push({
      t: "p",
      segs: ["The mint account could not be read in this run, so none of the onchain facts are verified here."],
    });
  }
  sections.push({ id: "onchain", title: "Onchain facts", nodes: onchainNodes });

  if (ctx.comparables) {
    const nodes: Node[] = [];
    const segs: Segment[] = [];
    if (has(facts, "cmp.category")) segs.push("Coingecko files this coin under ", tok(facts, "cmp.category"), ". ");
    if (has(facts, "cmp.sample")) segs.push("Among the largest ", tok(facts, "cmp.sample"), " members of that category that have a market cap, ");
    if (has(facts, "cmp.median_mcap")) segs.push("the median is worth ", tok(facts, "cmp.median_mcap"), " ");
    if (has(facts, "cmp.median_change")) segs.push("and moved ", tok(facts, "cmp.median_change"), " over the last day. ");
    if (has(facts, "cmp.position")) segs.push("This token sits at position ", tok(facts, "cmp.position"), " in that group.");
    segs.push(" The comparison covers one page of Coingecko's category list, ordered by market cap, not the whole category.");
    nodes.push({ t: "p", segs });
    const peerRows: Segment[][][] = [];
    for (let index = 0; index < 3; index += 1) {
      if (!has(facts, `cmp.peer_${index}_name`)) continue;
      peerRows.push([
        [tok(facts, `cmp.peer_${index}_name`)],
        [has(facts, `cmp.peer_${index}_mcap`) ? tok(facts, `cmp.peer_${index}_mcap`) : "not verified"],
        [has(facts, `cmp.peer_${index}_change`) ? tok(facts, `cmp.peer_${index}_change`) : "not verified"],
      ]);
    }
    if (peerRows.length > 0) {
      nodes.push({ t: "table", head: ["Peer", "Market cap", "Day change"], rows: peerRows });
    }
    sections.push({ id: "comparables", title: "Comparables", nodes });
  }

  const checkRows: Segment[][][] = checks.map((check) => [
    [check.title],
    [check.severity],
    [statusLabel(check.status)],
    check.finding,
  ]);
  sections.push({
    id: "checks",
    title: "Checks",
    nodes: [
      { t: "table", head: ["Check", "Weight", "Result", "Finding"], rows: checkRows },
      { t: "p", segs: ["Weight is how much a result moves the safety score: a failed high-weight check costs far more than a failed advisory one, and informational warnings cost nothing. The exact penalty for this run is in the formula attached to the safety score."] },
    ],
  });

  if (ctx.unverified.length > 0) {
    const items: Segment[][] = ctx.unverified.map((item, index) => {
      const noteKey = `note.${index}`;
      const head: Segment[] = [item.title, ": "];
      if (has(facts, noteKey)) head.push(tok(facts, noteKey));
      else head.push("not verified");
      return head;
    });
    sections.push({ id: "unverified", title: "Not verified in this run", nodes: [{ t: "ul", items }] });
  }

  const provenanceNodes: Node[] = [];
  provenanceNodes.push({
    t: "p",
    segs: [
      "This run made ",
      tok(facts, "run.requests"),
      " HTTP requests to Coingecko, GeckoTerminal and a public Solana RPC. Every figure above carries a citation number that points at the exact response behind it, and ",
      tok(facts, "run.untraced"),
      " figures are untraced. The audit page lists each request with its URL, fetch time and response hash, so a third party can check this memo without trusting it.",
    ],
  });
  provenanceNodes.push({ t: "attribution" });
  sections.push({ id: "provenance", title: "Provenance", nodes: provenanceNodes });

  return sections;
}

export function statusLabel(status: CheckResult["status"]): string {
  if (status === "pass") return "pass";
  if (status === "warn") return "warn";
  if (status === "fail") return "fail";
  return "not verified";
}

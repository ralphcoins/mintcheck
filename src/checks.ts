import type { AnalysisContext } from "./analyze.ts";
import type { FactStore } from "./facts.ts";
import type { CheckResult, CheckStatus, Segment } from "./types.ts";

export class Scope {
  facts: FactStore;
  keys: string[] = [];
  constructor(facts: FactStore) {
    this.facts = facts;
  }

  tok(key: string): Segment {
    const fact = this.facts.must(key);
    if (!this.keys.includes(key)) this.keys.push(key);
    return { fact: fact.id };
  }

  has(key: string): boolean {
    return this.facts.has(key);
  }

  result(input: {
    id: string;
    title: string;
    severity: CheckResult["severity"];
    status: CheckStatus;
    finding: Segment[];
  }): CheckResult {
    const requests = [
      ...new Set(
        this.keys.flatMap((key) => this.facts.must(key).source.requests),
      ),
    ];
    return {
      id: input.id,
      title: input.title,
      severity: input.severity,
      status: input.status,
      finding: input.finding,
      facts: this.keys.map((key) => this.facts.must(key).id),
      requests,
    };
  }
}

export function addPolicyFacts(facts: FactStore): void {
  const policy = (key: string, label: string, value: number, display: string, note: string): void => {
    if (facts.has(key)) return;
    facts.add({
      key,
      label,
      raw: value,
      display,
      source: { requests: [], formula: `policy threshold, ${note} (src/checks.ts)` },
      provider: "derived",
    });
  };
  policy("policy.liquidity_floor", "Liquidity floor", 0.5, "0.5%", "reserves below this share of market cap fail");
  policy("policy.liquidity_warn", "Liquidity warning level", 2, "2%", "reserves below this share of market cap warn");
  policy("policy.divergence_warn", "Price divergence warning level", 2, "2%", "DEX and market price gap that warns");
  policy("policy.divergence_fail", "Price divergence fail level", 5, "5%", "DEX and market price gap that fails");
  policy("policy.turnover_floor", "Turnover floor", 0.05, "0.05%", "day volume below this share of market cap warns");
  policy("policy.freshness_minutes", "Freshness limit", 15, "15 min", "a price older than this warns");
  policy("policy.pool_floor", "Pool count floor", 3, "3", "fewer indexed pools than this warns");
  policy("policy.concentration_warn", "Concentration warning level", 80, "80%", "largest-account share above this warns");
  policy("policy.supply_tolerance", "Supply tolerance", 5, "5%", "onchain and reported supply gap above this fails");
  policy("policy.supply_notice", "Supply notice level", 1, "1%", "supply gap above this warns");
  policy("policy.max_score", "Safety score maximum", 100, "100", "the safety score is reported on a scale of this size, higher is safer");
  policy("policy.dev_holding_warn", "Developer holding warning level", 10, "10%", "developer holdings above this share of supply warn");
  policy("policy.dev_holding_fail", "Developer holding fail level", 25, "25%", "developer holdings above this share of supply fail");
  policy("policy.citation_top", "Citation sample", 3, "3", "how many pools and peers are listed in the memo");
}

export function isStablecoin(ctx: AnalysisContext): boolean {
  const categories = ctx.coingecko?.categories ?? [];
  return categories.some((category) => /stablecoin/i.test(category));
}

export function buildChecks(ctx: AnalysisContext): CheckResult[] {
  const facts = ctx.facts;
  addPolicyFacts(facts);
  const checks: CheckResult[] = [];
  const onchain = ctx.onchain;
  const cg = ctx.coingecko;
  const gt = ctx.geckoTerminal;

  {
    const scope = new Scope(facts);
    if (ctx.identity.listed === null) {
      checks.push(scope.result({
        id: "coingecko_listing",
        title: "Coingecko spot listing",
        severity: "warn",
        status: "skipped",
        finding: [
          "Coingecko did not answer the identity lookup for this mint in this run, so whether it lists the token is not verified. Nothing here says the mint is unlisted.",
        ],
      }));
    } else if (ctx.identity.listed && scope.has("token.coingecko_id")) {
      checks.push(scope.result({
        id: "coingecko_listing",
        title: "Coingecko spot listing",
        severity: "warn",
        status: "pass",
        finding: [
          "Coingecko lists this mint as ",
          scope.tok("token.coingecko_id"),
          ", so the memo can compare market data against onchain state.",
        ],
      }));
    } else {
      checks.push(scope.result({
        id: "coingecko_listing",
        title: "Coingecko spot listing",
        severity: "warn",
        status: "warn",
        finding: [
          "Coingecko does not index this mint among its spot coins, so there is no market cap rank, no category comparables and no second source to reconcile supply against. The market figures below are GeckoTerminal onchain data only.",
        ],
      }));
    }
  }

  {
    const scope = new Scope(facts);
    if (!onchain || onchain.mintAuthority === undefined) {
      checks.push(scope.result({
        id: "mint_authority",
        title: "Mint authority",
        severity: "high",
        status: "skipped",
        finding: ["The mint account could not be read, so mint authority is not verified."],
      }));
    } else if (onchain.mintAuthority === null) {
      checks.push(scope.result({
        id: "mint_authority",
        title: "Mint authority",
        severity: "high",
        status: "pass",
        finding: ["The mint authority is ", scope.tok("rpc.mint_authority"), ", so no one can mint new supply."],
      }));
    } else {
      const stable = isStablecoin(ctx);
      checks.push(scope.result({
        id: "mint_authority",
        title: "Mint authority",
        severity: stable ? "info" : "high",
        status: stable ? "warn" : "fail",
        finding: [
          "The mint authority is still ",
          scope.tok("rpc.mint_authority"),
          ": ",
          stable
            ? "this is an issuer-controlled stablecoin, where a live mint authority is expected; confirm that the authority is the issuer's."
            : "whoever holds it can mint unlimited new supply at any time.",
        ],
      }));
    }
  }

  {
    const scope = new Scope(facts);
    if (!onchain || onchain.freezeAuthority === undefined) {
      checks.push(scope.result({
        id: "freeze_authority",
        title: "Freeze authority",
        severity: "high",
        status: "skipped",
        finding: ["The mint account could not be read, so freeze authority is not verified."],
      }));
    } else if (onchain.freezeAuthority === null) {
      checks.push(scope.result({
        id: "freeze_authority",
        title: "Freeze authority",
        severity: "high",
        status: "pass",
        finding: ["The freeze authority is ", scope.tok("rpc.freeze_authority"), ", so holders cannot be frozen out of their balances."],
      }));
    } else {
      const stable = isStablecoin(ctx);
      checks.push(scope.result({
        id: "freeze_authority",
        title: "Freeze authority",
        severity: stable ? "info" : "high",
        status: stable ? "warn" : "fail",
        finding: [
          "The freeze authority is still ",
          scope.tok("rpc.freeze_authority"),
          ": ",
          stable
            ? "this is an issuer-controlled stablecoin, where a freeze authority is normal; confirm that it is the issuer's."
            : "it can freeze any holder's token account, which blocks selling.",
        ],
      }));
    }
  }

  {
    const scope = new Scope(facts);
    if (!onchain) {
      checks.push(scope.result({
        id: "token_program",
        title: "Token program extensions",
        severity: "high",
        status: "skipped",
        finding: ["The mint account could not be read, so the token program is not verified."],
      }));
    } else {
      const privileged = onchain.extensions.filter((name) =>
        ["permanentDelegate", "transferHook", "transferFeeConfig", "nonTransferable", "interestBearingConfig"].includes(name),
      );
      const hard = privileged.filter((name) => ["permanentDelegate", "transferHook", "nonTransferable"].includes(name));
      if (onchain.program !== "Token-2022") {
        checks.push(scope.result({
          id: "token_program",
          title: "Token program extensions",
          severity: "high",
          status: "pass",
          finding: ["The mint is owned by the ", scope.tok("rpc.program"), " program, which has no extension hooks on transfers."],
        }));
      } else if (hard.length > 0) {
        const stable = isStablecoin(ctx);
        checks.push(scope.result({
          id: "token_program",
          title: "Token program extensions",
          severity: stable ? "info" : "high",
          status: stable ? "warn" : "fail",
          finding: [
            "The mint is owned by the ",
            scope.tok("rpc.program"),
            " program with privileged extensions: ",
            scope.tok("rpc.extensions"),
            ". ",
            stable
              ? "Issuer-controlled stablecoins use these to enforce compliance and move tokens between wallets; confirm that the issuer controls them, because they do allow transfers outside normal token rules."
              : "A delegate or hook can move or block transfers outside normal token rules.",
          ],
        }));
      } else if (privileged.length > 0) {
        checks.push(scope.result({
          id: "token_program",
          title: "Token program extensions",
          severity: "warn",
          status: "warn",
          finding: [
            "The mint is owned by the ",
            scope.tok("rpc.program"),
            " program with extensions: ",
            scope.tok("rpc.extensions"),
            ". Fees or interest can be applied to transfers.",
          ],
        }));
      } else if (onchain.extensions.length > 0) {
        checks.push(scope.result({
          id: "token_program",
          title: "Token program extensions",
          severity: "high",
          status: "pass",
          finding: [
            "The mint is owned by the ",
            scope.tok("rpc.program"),
            " program. The extensions it enables are ",
            scope.tok("rpc.extensions"),
            ", and none of them can move or block a transfer.",
          ],
        }));
      } else {
        checks.push(scope.result({
          id: "token_program",
          title: "Token program extensions",
          severity: "high",
          status: "pass",
          finding: ["The mint is owned by the ", scope.tok("rpc.program"), " program and enables no transfer hooks or extensions."],
        }));
      }
    }
  }

  {
    const scope = new Scope(facts);
    if (!scope.has("rpc.supply_delta") || !scope.has("supply.basis")) {
      checks.push(scope.result({
        id: "supply_reconciliation",
        title: "Supply reconciliation",
        severity: "high",
        status: "skipped",
        finding: ["No Solana-only supply figure was available to compare the mint against, so supply is not reconciled in this run."],
      }));
    } else {
      const delta = facts.must("rpc.supply_delta").raw as number;
      const abs = Math.abs(delta);
      checks.push(scope.result({
        id: "supply_reconciliation",
        title: "Supply reconciliation",
        severity: "high",
        status: abs > 5 ? "fail" : abs > 1 ? "warn" : "pass",
        finding: [
          "Onchain supply is ",
          scope.tok("rpc.supply"),
          " against ",
          scope.tok("supply.basis"),
          ", a gap of ",
          scope.tok("rpc.supply_delta"),
          " against a tolerance of ",
          scope.tok("policy.supply_tolerance"),
          ".",
        ],
      }));
    }
  }

  {
    const scope = new Scope(facts);
    if (!scope.has("derived.liquidity_ratio") || !gt) {
      checks.push(scope.result({
        id: "liquidity_depth",
        title: "DEX liquidity depth",
        severity: "warn",
        status: "skipped",
        finding: ["No DEX reserve or market cap was available, so liquidity depth is not measured in this run."],
      }));
    } else {
      const ratio = facts.must("derived.liquidity_ratio").raw as number;
      const turnover = scope.has("derived.turnover") ? (facts.must("derived.turnover").raw as number) : null;
      const active = turnover !== null && turnover >= 1;
      const status = ratio >= 2 ? "pass" : ratio >= 0.5 ? "warn" : active ? "warn" : "fail";
      const segs: Segment[] = [
        "Aggregate Solana pool reserves are ",
        scope.tok("gt.reserve"),
        ", which is ",
        scope.tok("derived.liquidity_ratio"),
        " of market value, against a floor of ",
        scope.tok("policy.liquidity_floor"),
        " and a warning level of ",
        scope.tok("policy.liquidity_warn"),
        ". Pool reserves only: centralised exchange depth is not measured here",
      ];
      if (active && ratio < 0.5) {
        segs.push(
          ", but day volume of ",
          scope.tok("derived.turnover"),
          " of market cap shows trading depth elsewhere, so this is a warning rather than a failure.",
        );
      } else {
        segs.push(".");
      }
      checks.push(scope.result({
        id: "liquidity_depth",
        title: "DEX liquidity depth",
        severity: "warn",
        status,
        finding: segs,
      }));
    }
  }

  {
    const scope = new Scope(facts);
    if (!scope.has("gt.pool_count")) {
      checks.push(scope.result({
        id: "pool_count",
        title: "Pool count",
        severity: "warn",
        status: "skipped",
        finding: ["No pool list was returned, so the pool count is not verified."],
      }));
    } else {
      const count = facts.must("gt.pool_count").raw as number;
      checks.push(scope.result({
        id: "pool_count",
        title: "Pool count",
        severity: "warn",
        status: count < 3 ? "warn" : "pass",
        finding: [
          "Solana pools indexed by GeckoTerminal: ",
          scope.tok("gt.pool_count"),
          ". The floor is ",
          scope.tok("policy.pool_floor"),
          "; fewer pools means one venue can dominate price discovery.",
        ],
      }));
    }
  }

  {
    const scope = new Scope(facts);
    if (!scope.has("derived.price_divergence") || !gt || !cg) {
      checks.push(scope.result({
        id: "price_agreement",
        title: "Price agreement",
        severity: "warn",
        status: "skipped",
        finding: ["Both a DEX price and a market price are needed, and this run is missing one of them."],
      }));
    } else {
      const divergence = facts.must("derived.price_divergence").raw as number;
      checks.push(scope.result({
        id: "price_agreement",
        title: "Price agreement",
        severity: "warn",
        status: divergence > 5 ? "fail" : divergence > 2 ? "warn" : "pass",
        finding: [
          "The deepest DEX price is ",
          scope.tok("gt.price"),
          " against Coingecko's ",
          scope.tok("cg.price"),
          ", a gap of ",
          scope.tok("derived.price_divergence"),
          ". The warning level is ",
          scope.tok("policy.divergence_warn"),
          " and the fail level is ",
          scope.tok("policy.divergence_fail"),
          ".",
        ],
      }));
    }
  }

  {
    const scope = new Scope(facts);
    if (!scope.has("derived.turnover")) {
      checks.push(scope.result({
        id: "turnover",
        title: "Trading turnover",
        severity: "warn",
        status: "skipped",
        finding: ["A day volume and a market cap are needed to measure turnover, and this run has only one."],
      }));
    } else {
      const turnover = facts.must("derived.turnover").raw as number;
      const volumeKey = scope.has("cg.volume_24h") ? "cg.volume_24h" : "gt.volume_24h";
      checks.push(scope.result({
        id: "turnover",
        title: "Trading turnover",
        severity: "warn",
        status: turnover < 0.05 ? "warn" : "pass",
        finding: [
          "Day volume is ",
          scope.tok(volumeKey),
          ", which is ",
          scope.tok("derived.turnover"),
          " of market cap. Below ",
          scope.tok("policy.turnover_floor"),
          " a position is hard to exit without moving the price.",
        ],
      }));
    }
  }

  {
    const scope = new Scope(facts);
    if (!ctx.collisions) {
      checks.push(scope.result({
        id: "ticker_collisions",
        title: "Ticker collisions",
        severity: "warn",
        status: "skipped",
        finding: ["The Coingecko search call did not complete, so ticker collisions are not counted."],
      }));
    } else if (ctx.collisions.count === 0) {
      checks.push(scope.result({
        id: "ticker_collisions",
        title: "Ticker collisions",
        severity: "warn",
        status: "pass",
        finding: ["No other Coingecko coin uses the ", scope.tok("token.symbol"), " ticker, so the ticker is unambiguous."],
      }));
    } else {
      checks.push(scope.result({
        id: "ticker_collisions",
        title: "Ticker collisions",
        severity: "info",
        status: "warn",
        finding: [
          "Coins sharing the ",
          scope.tok("token.symbol"),
          " ticker in Coingecko: ",
          scope.tok("identity.symbol_collisions"),
          " — ",
          scope.tok("identity.symbol_collision_names"),
          ". Always match the mint address, not the ticker.",
        ],
      }));
    }
  }

  {
    const scope = new Scope(facts);
    if (!cg?.lastUpdated || !scope.has("cg.last_updated")) {
      checks.push(scope.result({
        id: "price_freshness",
        title: "Price freshness",
        severity: "warn",
        status: "skipped",
        finding: ["Coingecko did not return a last-updated timestamp, so price freshness is not verified."],
      }));
    } else {
      const ageMinutes = (ctx.nowMs - Date.parse(cg.lastUpdated)) / 60_000;
      const stale = Number.isFinite(ageMinutes) && ageMinutes > 15;
      checks.push(scope.result({
        id: "price_freshness",
        title: "Price freshness",
        severity: "warn",
        status: stale ? "warn" : "pass",
        finding: [
          "Coingecko last updated this market at ",
          scope.tok("cg.last_updated"),
          ". A price older than ",
          scope.tok("policy.freshness_minutes"),
          " is treated as stale.",
        ],
      }));
    }
  }

  {
    const scope = new Scope(facts);
    if (scope.has("gt.top10_share")) {
      const share = facts.must("gt.top10_share").raw as number;
      const segs: Segment[] = [
        "The ten largest holders control ",
        scope.tok("gt.top10_share"),
        " of supply, across ",
        scope.tok("gt.holders"),
        " holders indexed by GeckoTerminal (pool vaults included, so a deep pool raises this). Warning level is ",
        scope.tok("policy.concentration_warn"),
        ".",
      ];
      if (scope.has("gt.holders_updated")) segs.push(" Holder data as of ", scope.tok("gt.holders_updated"), ".");
      checks.push(scope.result({
        id: "holder_concentration",
        title: "Holder concentration",
        severity: "warn",
        status: share > 80 ? "warn" : "pass",
        finding: segs,
      }));
    } else if (scope.has("rpc.top10_share")) {
      const share = facts.must("rpc.top10_share").raw as number;
      checks.push(scope.result({
        id: "holder_concentration",
        title: "Holder concentration",
        severity: "warn",
        status: share > 80 ? "warn" : "pass",
        finding: [
          "The ",
          scope.tok("rpc.holder_sample"),
          " largest token accounts hold ",
          scope.tok("rpc.top10_share"),
          " of supply. Warning level is ",
          scope.tok("policy.concentration_warn"),
          ".",
        ],
      }));
    } else {
      checks.push(scope.result({
        id: "holder_concentration",
        title: "Holder concentration",
        severity: "warn",
        status: "skipped",
        finding: ["Holder concentration is not verified: neither GeckoTerminal nor the public RPC returned a holder distribution in this run."],
      }));
    }
  }

  {
    const scope = new Scope(facts);
    const gtMint = ctx.geckoTerminal?.mintAuthorityFlag ?? null;
    const gtFreeze = ctx.geckoTerminal?.freezeAuthorityFlag ?? null;
    const rpcMint = ctx.onchain?.mintAuthority;
    const rpcFreeze = ctx.onchain?.freezeAuthority;
    if (gtMint === null || gtFreeze === null || rpcMint === undefined || rpcFreeze === undefined) {
      checks.push(scope.result({
        id: "authority_crosscheck",
        title: "Authority cross-check",
        severity: "warn",
        status: "skipped",
        finding: ["Both sources are needed to cross-check the authorities, and one of them did not report in this run."],
      }));
    } else {
      const gtMintLive = gtMint === "yes";
      const gtFreezeLive = gtFreeze === "yes";
      const rpcMintLive = rpcMint !== null;
      const rpcFreezeLive = rpcFreeze !== null;
      const agree = gtMintLive === rpcMintLive && gtFreezeLive === rpcFreezeLive;
      checks.push(scope.result({
        id: "authority_crosscheck",
        title: "Authority cross-check",
        severity: "warn",
        status: agree ? "pass" : "warn",
        finding: agree
          ? [
            "GeckoTerminal and the mint account agree: mint authority ",
            scope.tok("gt.mint_authority_flag"),
            ", freeze authority ",
            scope.tok("gt.freeze_authority_flag"),
            ".",
          ]
          : [
            "The two sources disagree: GeckoTerminal reports mint authority ",
            scope.tok("gt.mint_authority_flag"),
            " and freeze authority ",
            scope.tok("gt.freeze_authority_flag"),
            ", while the mint account shows ",
            scope.tok("rpc.mint_authority"),
            " and ",
            scope.tok("rpc.freeze_authority"),
            ". Treat the stricter reading as the real one.",
          ],
      }));
    }
  }

  {
    const scope = new Scope(facts);
    if (!scope.has("gt.honeypot")) {
      checks.push(scope.result({
        id: "honeypot",
        title: "Honeypot check",
        severity: "high",
        status: "skipped",
        finding: ["No honeypot flag was returned for this token in this run."],
      }));
    } else {
      const flag = String(facts.must("gt.honeypot").raw);
      checks.push(scope.result({
        id: "honeypot",
        title: "Honeypot check",
        severity: "high",
        status: flag === "yes" ? "fail" : flag === "no" ? "pass" : "skipped",
        finding: flag === "yes"
          ? ["GeckoTerminal flags this token as a honeypot: ", scope.tok("gt.honeypot"), ". Trades that buy may not be able to sell."]
          : flag === "no"
            ? ["GeckoTerminal has tested this token and does not flag it as a honeypot (", scope.tok("gt.honeypot"), ")."]
            : ["GeckoTerminal has not classified this token for honeypot behaviour (", scope.tok("gt.honeypot"), "), so this is not verified."],
      }));
    }
  }

  {
    const scope = new Scope(facts);
    if (!scope.has("gt.dev_holding")) {
      checks.push(scope.result({
        id: "developer_holding",
        title: "Developer holdings",
        severity: "warn",
        status: "skipped",
        finding: ["GeckoTerminal returned no developer-holding figure for this token in this run."],
      }));
    } else {
      const share = facts.must("gt.dev_holding").raw as number;
      checks.push(scope.result({
        id: "developer_holding",
        title: "Developer holdings",
        severity: "warn",
        status: share > 25 ? "fail" : share > 10 ? "warn" : "pass",
        finding: [
          "GeckoTerminal attributes ",
          scope.tok("gt.dev_holding"),
          " of supply to the developer address. Above ",
          scope.tok("policy.dev_holding_warn"),
          " is a warning, above ",
          scope.tok("policy.dev_holding_fail"),
          " a failure.",
        ],
      }));
    }
  }

  {
    const scope = new Scope(facts);
    if (!scope.has("cg.ath_change")) {
      checks.push(scope.result({
        id: "drawdown",
        title: "Drawdown from all-time high",
        severity: "info",
        status: "skipped",
        finding: ["No all-time high figure was returned by Coingecko for this coin."],
      }));
    } else {
      const drawdown = facts.must("cg.ath_change").raw as number;
      checks.push(scope.result({
        id: "drawdown",
        title: "Drawdown from all-time high",
        severity: "info",
        status: "pass",
        finding: [
          "The price is ",
          scope.tok("cg.ath_change"),
          " from its all-time high. This is context for volatility, not a risk flag on its own.",
        ],
      }));
    }
  }

  return checks;
}

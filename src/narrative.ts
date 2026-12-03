import type { Config } from "./config.ts";
import type { FactStore } from "./facts.ts";
import type { AnalysisContext } from "./analyze.ts";
import type { CheckResult, Section, Segment, Verdict } from "./types.ts";

export interface NarrativeResult {
  used: boolean;
  model: string | null;
  rejected: boolean;
  reason: string | null;
  sections: Section[];
}

const NO_NARRATIVE: NarrativeResult = { used: false, model: null, rejected: false, reason: null, sections: [] };

export function factTable(facts: FactStore): string {
  return facts
    .all()
    .map((fact) => `${fact.id}\t${fact.label}\t${fact.display}`)
    .join("\n");
}

export function checkSummary(checks: CheckResult[], verdict: Verdict): string {
  const lines = checks.map((check) => `- ${check.title}: ${check.status}`);
  lines.push(`- Risk score: ${verdict.score} of 100 (${verdict.bucket})`);
  return lines.join("\n");
}

export interface NarrativeValidation {
  ok: boolean;
  reason: string | null;
  segs: Segment[];
  tokens: string[];
}

export function validateNarrativeOutput(text: string, facts: FactStore): NarrativeValidation {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "empty output", segs: [], tokens: [] };
  }
  const segs: Segment[] = [];
  const tokens: string[] = [];
  const pattern = /\{\{([a-zA-Z0-9_.]+)\}\}/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(trimmed)) !== null) {
    const before = trimmed.slice(lastIndex, match.index);
    if (before) segs.push(before);
    const id = match[1];
    const fact = facts.byId(id);
    if (!fact) {
      return { ok: false, reason: `unknown fact token ${id}`, segs: [], tokens: [] };
    }
    segs.push({ fact: id });
    tokens.push(id);
    lastIndex = match.index + match[0].length;
  }
  const tail = trimmed.slice(lastIndex);
  if (tail) segs.push(tail);
  const residual = segs.filter((seg): seg is string => typeof seg === "string").join(" ");
  if (/\d/.test(residual)) {
    const match = residual.match(/[^\n]{0,30}\d[^\n]{0,30}/);
    return { ok: false, reason: `literal digit in output: "${match?.[0].trim() ?? "?"}"`, segs: [], tokens: [] };
  }
  if (tokens.length < 2) {
    return { ok: false, reason: "fewer than two citations, so the summary would not be grounded", segs: [], tokens: [] };
  }
  if (/\{\{|\}\}/.test(residual)) {
    return { ok: false, reason: "malformed fact token", segs: [], tokens: [] };
  }
  return { ok: true, reason: null, segs, tokens };
}

export async function composeNarrative(
  ctx: AnalysisContext,
  checks: CheckResult[],
  verdict: Verdict,
  config: Config,
  facts: FactStore,
  fixtures: Record<string, { status: number; body: unknown }> | null,
): Promise<NarrativeResult> {
  if (!config.llm) return NO_NARRATIVE;
  const factBlock = factTable(facts).slice(0, 12_000);
  const system =
    "You write a short due-diligence note about a Solana token. Hard rules: " +
    "(1) never type a digit or numeral yourself, (2) every figure you mention must be written as a token like {{f12}} using only ids from the table, " +
    "(3) do not invent data, (4) three or four sentences of prose, no lists, no headings, no advice to buy or sell.";
  const user = [
    "Fact table (id, label, display value):",
    factBlock,
    "",
    "Check results:",
    checkSummary(checks, verdict),
    "",
    "Write the note. State the verdict, the two most important findings, and what was not verified. Use at least two fact tokens.",
  ].join("\n");

  const endpoint = `${config.llm.baseUrl.replace(/\/$/, "")}/chat/completions`;
  try {
    let body: unknown;
    if (fixtures && fixtures[endpoint]) {
      body = fixtures[endpoint].body;
    } else {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.llm.apiKey}`,
        },
        body: JSON.stringify({
          model: config.llm.model,
          temperature: 0.2,
          max_tokens: 500,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!response.ok) {
        return { used: false, model: config.llm.model, rejected: true, reason: `model endpoint returned HTTP ${response.status}`, sections: [] };
      }
      body = await response.json();
    }
    const content = extractContent(body);
    const validation = validateNarrativeOutput(content, facts);
    if (!validation.ok) {
      return { used: false, model: config.llm.model, rejected: true, reason: validation.reason, sections: [] };
    }
    return {
      used: true,
      model: config.llm.model,
      rejected: false,
      reason: null,
      sections: [{ id: "narrative", title: "Analyst summary", nodes: [{ t: "p", segs: validation.segs }] }],
    };
  } catch (error) {
    return {
      used: false,
      model: config.llm.model,
      rejected: false,
      reason: error instanceof Error ? error.message : String(error),
      sections: [],
    };
  }
}

function extractContent(body: unknown): string {
  const typed = body as { choices?: Array<{ message?: { content?: string } }>; content?: string };
  const content = typed?.choices?.[0]?.message?.content ?? typed?.content ?? "";
  return typeof content === "string" ? content : "";
}

import type { FactStore } from "./facts.ts";
import { isFactToken } from "./facts.ts";
import type { Segment } from "./types.ts";

export class GroundingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GroundingError";
  }
}

export interface Span {
  start: number;
  end: number;
  fact: string;
}

export interface Rendered {
  text: string;
  html: string;
  spans: Span[];
  figures: number;
}

const DIGIT = /[0-9]/;

export function assertDigitFree(label: string, where: string): void {
  if (DIGIT.test(label)) {
    throw new GroundingError(
      `${where} "${label}" contains a literal digit. Labels and headings must be digit-free; put figures in fact tokens.`,
    );
  }
}

export function renderSegment(
  segs: Segment[],
  facts: FactStore,
  out: { text: string; html: string; spans: Span[] },
  options: { chip?: boolean } = {},
): void {
  for (const seg of segs) {
    if (isFactToken(seg)) {
      const fact = facts.byId(seg.fact);
      if (!fact) throw new GroundingError(`unknown fact token ${seg.fact}`);
      const start = out.text.length;
      out.text += fact.display;
      const ordinal = facts.ordinal(fact.id);
      const title = `${fact.label} = ${fact.display} · ${sourceLabel(fact.provider)}${fact.source.path ? ` · ${fact.source.path}` : ""}`;
      const body = escapeHtml(fact.display);
      out.html += options.chip === false
        ? `<span class="fact" data-fact="${fact.id}" title="${escapeAttr(title)}">${body}</span>`
        : `<span class="fact" data-fact="${fact.id}" title="${escapeAttr(title)}">${body}<sup class="cite">${ordinal}</sup></span>`;
      out.spans.push({ start, end: out.text.length, fact: fact.id });
      continue;
    }
    if (typeof seg !== "string") throw new GroundingError("segment must be a string or a fact token");
    if (DIGIT.test(seg)) {
      throw new GroundingError(
        `literal text "${seg}" contains a digit. Every figure must come from a fact token so it can be traced to a response.`,
      );
    }
    out.text += seg;
    out.html += escapeHtml(seg);
  }
}

export function startBuffer(): { text: string; html: string; spans: Span[] } {
  return { text: "", html: "", spans: [] };
}

export function finishBuffer(out: { text: string; html: string; spans: Span[] }): Rendered {
  return {
    text: out.text,
    html: out.html,
    spans: out.spans,
    figures: countFigures(out.text, out.spans),
  };
}

function digitRunEnd(text: string, start: number): number {
  let index = start;
  while (index < text.length) {
    if (DIGIT.test(text[index])) {
      index += 1;
      continue;
    }
    const isSeparator = text[index] === "," || text[index] === ".";
    if (isSeparator && index + 1 < text.length && DIGIT.test(text[index + 1])) {
      index += 1;
      continue;
    }
    break;
  }
  return index;
}

export function countFigures(text: string, spans: Span[]): number {
  let figures = 0;
  let index = 0;
  while (index < text.length) {
    const span = spans.find((candidate) => index >= candidate.start && index < candidate.end);
    if (span) {
      figures += 1;
      index = span.end;
      continue;
    }
    if (DIGIT.test(text[index])) figures += 1;
    index += 1;
  }
  return figures;
}

export interface ValidationResult {
  ok: boolean;
  figures: number;
  traced: number;
  untraced: { offset: number; context: string }[];
}

export function validateGrounding(text: string, spans: Span[]): ValidationResult {
  const untraced: { offset: number; context: string }[] = [];
  let figures = 0;
  let traced = 0;
  let index = 0;
  while (index < text.length) {
    const span = spans.find((candidate) => index >= candidate.start && index < candidate.end);
    if (span) {
      figures += 1;
      traced += 1;
      index = span.end;
      continue;
    }
    if (DIGIT.test(text[index])) {
      figures += 1;
      const start = Math.max(0, index - 30);
      const stop = digitRunEnd(text, index);
      const end = Math.min(text.length, stop + 30);
      untraced.push({ offset: index, context: text.slice(start, end).replace(/\s+/g, " ") });
      index = stop;
      continue;
    }
    index += 1;
  }
  return { ok: untraced.length === 0, figures, traced, untraced };
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/'/g, "&#39;");
}

export function sourceLabel(provider: string): string {
  if (provider === "coingecko") return "Coingecko";
  if (provider === "geckoterminal") return "GeckoTerminal";
  if (provider === "solana-rpc") return "Solana RPC";
  return "derived from cited figures";
}

import type { Fact, RunRecord } from "./types.ts";

export interface Mismatch {
  fact: string;
  key: string;
  expected: unknown;
  found: unknown;
}

export interface RederiveReport {
  checked: number;
  matched: number;
  mismatched: Mismatch[];
  notRederivable: number;
  reasons: Record<string, number>;
}

/** Resolve a dotted path with numeric indexes against a parsed JSON body. */
export function resolvePath(body: unknown, path: string): { found: boolean; value: unknown } {
  const tokens: (string | number)[] = [];
  const pattern = /([^.[\]]+)|\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(path)) !== null) {
    if (match[1]) tokens.push(match[1]);
    else if (match[2]) tokens.push(Number(match[2]));
  }
  let current: unknown = body;
  for (const token of tokens) {
    if (typeof token === "number") {
      if (!Array.isArray(current) || current[token] === undefined) return { found: false, value: undefined };
      current = current[token];
      continue;
    }
    if (current === null || typeof current !== "object") return { found: false, value: undefined };
    const record = current as Record<string, unknown>;
    if (!(token in record)) return { found: false, value: undefined };
    current = record[token];
  }
  return { found: true, value: current };
}

function isPrimitive(value: unknown): boolean {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}

function asNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "" && /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(value.trim())) return Number(value);
  return Number.NaN;
}

function equalValues(expected: unknown, found: unknown): boolean {
  if (expected === found) return true;
  const left = asNumber(expected);
  const right = asNumber(found);
  if (Number.isFinite(left) && Number.isFinite(right)) {
    const scale = Math.max(Math.abs(left), Math.abs(right), 1);
    return Math.abs(left - right) <= scale * 1e-9;
  }
  if (typeof expected === "string" && typeof found === "string") {
    return expected.trim().toLowerCase() === found.trim().toLowerCase();
  }
  return false;
}

/**
 * Re-derive every fact that points at a JSON path in a stored response, and compare it with the
 * value recorded in the run. Facts whose value is computed (a formula), a policy constant, or a
 * container rather than a scalar are counted separately, because the run's facts hash covers them.
 */
export function rederiveFacts(record: RunRecord, bodies: Map<string, unknown>): RederiveReport {
  const report: RederiveReport = { checked: 0, matched: 0, mismatched: [], notRederivable: 0, reasons: {} };
  const reason = (name: string): void => {
    report.reasons[name] = (report.reasons[name] ?? 0) + 1;
    report.notRederivable += 1;
  };
  for (const fact of record.facts as Fact[]) {
    if (fact.provider === "derived" || fact.source.formula) {
      reason("computed value");
      continue;
    }
    if (!fact.source.path) {
      reason("no JSON path");
      continue;
    }
    if (fact.source.path.includes("[]")) {
      reason("path addresses a list, not a value");
      continue;
    }
    const requestId = fact.source.requests[0];
    if (!requestId || !bodies.has(requestId)) {
      reason("response not stored");
      continue;
    }
    const resolved = resolvePath(bodies.get(requestId), fact.source.path);
    if (!resolved.found) {
      report.checked += 1;
      report.mismatched.push({ fact: fact.id, key: fact.key, expected: fact.raw, found: "(path not found)" });
      continue;
    }
    if (!isPrimitive(resolved.value)) {
      reason("path addresses a container");
      continue;
    }
    report.checked += 1;
    if (equalValues(fact.raw, resolved.value)) {
      report.matched += 1;
    } else {
      report.mismatched.push({ fact: fact.id, key: fact.key, expected: fact.raw, found: resolved.value });
    }
  }
  return report;
}

import type { Fact, Provider } from "./types.ts";

export interface AddFactInput {
  key: string;
  label: string;
  raw: number | string | boolean | null;
  display: string;
  source: { requests: string[]; path?: string; formula?: string; inputs?: string[] };
  unit?: string;
  provider: Provider | "derived";
  verified?: boolean;
}

export class FactStore {
  #facts: Fact[] = [];
  #byKey = new Map<string, Fact>();

  add(input: AddFactInput): Fact {
    if (this.#byKey.has(input.key)) {
      throw new Error(`duplicate fact key ${input.key}`);
    }
    const hasProvenance = input.source.requests.length > 0
      || (input.source.inputs?.length ?? 0) > 0
      || Boolean(input.source.formula);
    if (!hasProvenance) {
      throw new Error(`fact ${input.key} has no source request, inputs or formula`);
    }
    const fact: Fact = {
      id: `f${this.#facts.length + 1}`,
      key: input.key,
      label: input.label,
      raw: input.raw,
      display: input.display,
      unit: input.unit,
      provider: input.provider,
      source: input.source,
      verified: input.verified ?? true,
    };
    this.#facts.push(fact);
    this.#byKey.set(input.key, fact);
    return fact;
  }

  addFrom(
    key: string,
    label: string,
    raw: number | string | boolean | null,
    display: string,
    request: { id: string },
    path: string,
    provider: Provider,
    extra: { unit?: string; verified?: boolean } = {},
  ): Fact {
    return this.add({
      key,
      label,
      raw,
      display,
      source: { requests: [request.id], path },
      provider,
      unit: extra.unit,
      verified: extra.verified ?? true,
    });
  }

  derive(
    key: string,
    label: string,
    value: { raw: number | string | null; display: string; formula: string; inputs: string[]; requests: string[] },
    extra: { unit?: string } = {},
  ): Fact {
    return this.add({
      key,
      label,
      raw: value.raw,
      display: value.display,
      source: { formula: value.formula, inputs: value.inputs, requests: value.requests },
      provider: "derived",
      unit: extra.unit,
    });
  }

  has(key: string): boolean {
    return this.#byKey.has(key);
  }

  byKey(key: string): Fact | undefined {
    return this.#byKey.get(key);
  }

  must(key: string): Fact {
    const fact = this.#byKey.get(key);
    if (!fact) throw new Error(`missing fact ${key}`);
    return fact;
  }

  byId(id: string): Fact | undefined {
    return this.#facts.find((fact) => fact.id === id);
  }

  all(): Fact[] {
    return [...this.#facts];
  }

  token(key: string): { fact: string } {
    return { fact: this.must(key).id };
  }

  /** A fact token for a key that may be missing: renders as an explicit "not verified" string. */
  maybeToken(key: string): { fact: string } | string {
    const fact = this.#byKey.get(key);
    return fact ? { fact: fact.id } : "not verified";
  }

  ordinal(id: string): number {
    return this.#facts.findIndex((fact) => fact.id === id) + 1;
  }
}

export function isFactToken(segment: unknown): segment is { fact: string } {
  return typeof segment === "object" && segment !== null && "fact" in segment;
}

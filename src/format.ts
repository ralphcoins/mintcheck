const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
});

export function fmtUsd(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  const abs = Math.abs(value);
  if (abs === 0) return "$0.00";
  if (abs >= 1) return usd.format(value);
  return "$" + plainDecimal(value, abs >= 0.01 ? 6 : 12);
}

export function plainDecimal(value: number, maxDecimals: number): string {
  const fixed = value.toFixed(maxDecimals);
  if (fixed.includes(".")) return fixed.replace(/\.?0+$/, "");
  return fixed;
}

export function fmtUsdCompact(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  const units: [number, string][] = [
    [1e12, "T"],
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [size, suffix] of units) {
    if (abs >= size) {
      const scaled = abs / size;
      return `${sign}$${trimFloat(scaled, scaled >= 100 ? 1 : 2)}${suffix}`;
    }
  }
  return fmtUsd(value);
}

export function fmtPct(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  const body = trimFloat(Math.abs(value), digits);
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  if (body === "0" && value !== 0) {
    return `${sign}<0.${"0".repeat(Math.max(0, digits - 1))}1%`;
  }
  return `${sign}${body}%`;
}

/** A share of something, where a sign would be noise. */
export function fmtShare(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  const abs = Math.abs(value);
  const body = trimFloat(abs, digits);
  if (body === "0" && abs !== 0) return `<0.${"0".repeat(Math.max(0, digits - 1))}1%`;
  return `${body}%`;
}

export function fmtCompactNumber(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  const abs = Math.abs(value);
  const units: [number, string][] = [
    [1e12, "T"],
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [size, suffix] of units) {
    if (abs >= size) return `${trimFloat(abs / size, abs / size >= 100 ? 1 : 2)}${suffix}`;
  }
  return trimFloat(abs, abs >= 1 ? 2 : 6);
}

export function fmtNumber(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return trimFloat(value, digits);
}

export function trimFloat(value: number, digits: number): string {
  const fixed = value.toFixed(Math.max(0, Math.min(8, digits)));
  if (fixed.includes(".")) {
    return fixed.replace(/\.?0+$/, "");
  }
  return fixed;
}

export function fmtAge(iso: string | null, now = Date.now()): string {
  if (!iso) return "not verified";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "not verified";
  const seconds = Math.max(0, Math.round((now - t) / 1000));
  if (seconds < 90) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}


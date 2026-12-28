// What this browser's key spent today. The popup's list keeps the last twenty
// solves, too few to add up a busy day, so the background worker keeps a running
// sum: one number for one key and one day, in millionths of a dollar (whole
// numbers: prices are fractions of a cent and must add up exactly). The day is
// UTC, as the API's daily spending limit is. Pure functions, no browser API.

export interface Spent {
  /** The UTC day, as 2026-12-15. */
  day: string;
  /** Whose spending: the connected key's id, or "config" for a key from config.json. */
  key: string;
  micros: number;
}

export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The API's decimal string in millionths of a dollar; what is finer is cut off. Not an amount: 0. */
export function toMicros(amount: string | null): number {
  const m = /^(\d+)(?:\.(\d*))?$/.exec(amount ?? "");
  return m ? Number(m[1]) * 1_000_000 + Number((m[2] ?? "").padEnd(6, "0").slice(0, 6)) : 0;
}

function parse(stored: unknown): Spent | null {
  if (typeof stored !== "object" || stored === null) return null;
  const { day, key, micros } = stored as Record<string, unknown>;
  if (typeof day !== "string" || typeof key !== "string" || !Number.isSafeInteger(micros) || (micros as number) < 0) return null;
  return { day, key, micros: micros as number };
}

/** What `key` spent on the day of `now`, from what the profile keeps. */
export function spentToday(stored: unknown, key: string, now: number): number {
  const spent = parse(stored);
  return spent && spent.key === key && spent.day === utcDay(now) ? spent.micros : 0;
}

/** The sum after one more solve. A new day or another key starts from nothing. */
export function addSpend(stored: unknown, key: string, cost: string | null, at: number): Spent {
  return { day: utcDay(at), key, micros: spentToday(stored, key, at) + toMicros(cost) };
}

/**
 * The sum as money. From ten cents up: dollars and cents. Below, two telling
 * digits ($0.0041, $0.00088), because one solve costs a fraction of a cent and
 * cents alone would say $0.00 all day.
 */
export function spentMoney(micros: number): string {
  if (micros <= 0) return "$0.00";
  const step = 10 ** Math.max(0, String(micros).length - 2);
  const rounded = Math.round(micros / step) * step;
  if (rounded >= 100_000) {
    const cents = Math.round(micros / 10_000);
    return `$${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
  }
  const digits = String(rounded).padStart(6, "0").replace(/0+$/, "");
  return `$0.${digits.padEnd(2, "0")}`;
}

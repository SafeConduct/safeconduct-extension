// The solvers' names. A task names its provider by an id ("capmonster"); the API's
// public provider list has the name the site writes ("CapMonster Cloud"). The
// background worker reads that list without the key and keeps the names for a day.
// Pure functions, no browser API.

export type Names = Record<string, string>;

export const NAMES_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_NAMES = 200;
const MAX_LENGTH = 40;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** id to name, from the answer of GET /v1/stats/providers. Whatever is not an id with a name is left out. */
export function namesFromList(json: unknown): Names {
  const names: Names = {};
  const list = isRecord(json) && Array.isArray(json["providers"]) ? json["providers"] : [];
  let kept = 0;
  for (const row of list) {
    if (kept >= MAX_NAMES) break;
    if (!isRecord(row)) continue;
    const { provider, name } = row;
    if (typeof provider !== "string" || !provider || typeof name !== "string" || !name.trim()) continue;
    Object.defineProperty(names, provider, { value: name.trim().slice(0, MAX_LENGTH), enumerable: true, writable: true, configurable: true });
    kept++;
  }
  return names;
}

/** The names the profile keeps ({ at, names }), and whether it is time to read the list again. */
export function freshNames(stored: unknown, now: number): { names: Names; stale: boolean } {
  if (!isRecord(stored) || typeof stored["at"] !== "number" || !isRecord(stored["names"])) return { names: {}, stale: true };
  const names: Names = {};
  for (const [id, name] of Object.entries(stored["names"])) if (typeof name === "string") names[id] = name;
  const age = now - stored["at"];
  return { names, stale: age < 0 || age > NAMES_TTL_MS };
}

/** A solver by its name, or by its id when the list has no name for it. */
export const providerName = (id: string, names: Names): string => (Object.hasOwn(names, id) ? names[id]! : id);

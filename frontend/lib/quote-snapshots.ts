/** Validate the provider's zoned calendar timestamp, including real month lengths. */
export function validQuoteTime(value: unknown, latest: number): value is string {
  if (typeof value !== "string") return false;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!parts) return false;
  const [year, month, day, hour, minute, second] = parts.slice(1, 7).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const offsetHour = Number(parts[9] ?? 0), offsetMinute = Number(parts[10] ?? 0);
  const parsed = Date.parse(value);
  return year >= 2000 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day && hour < 24 && minute < 60 && second < 60
    && offsetHour <= 14 && offsetMinute < 60 && (offsetHour !== 14 || offsetMinute === 0)
    && Number.isFinite(parsed) && parsed <= latest;
}

/** Merge validated quote reads by full identity. Bootstrap/cache is not a
 * complete-market snapshot and must never erase a detail-only instrument. */
export function mergeQuoteSnapshots<T extends {id: string; asOf: string; marketState?: string}>(current: T[], incoming: T[]): T[] {
  if (!incoming.length) return current;
  const rows = new Map(current.map(item => [item.id, item]));
  for (const item of incoming) {
    const previous = rows.get(item.id);
    if (!previous) { rows.set(item.id, item); continue; }
    const nextTime = Date.parse(item.asOf), previousTime = Date.parse(previous.asOf);
    // A delayed optional local cache cannot replace a live read, even with
    // a later timestamp from an incorrectly set device clock.
    if (item.marketState === "CACHED" && previous.marketState !== "CACHED") continue;
    if (previous.marketState === "CACHED" && item.marketState !== "CACHED") { rows.set(item.id, item); continue; }
    if (!Number.isFinite(nextTime) || nextTime < previousTime) continue;
    // Repeated socket frames are common. Same timestamp alone is insufficient:
    // the provider may correct a price or a market state within that timestamp.
    if (item.asOf === previous.asOf) {
      const keys = Object.keys(item) as (keyof T)[];
      if (keys.length === Object.keys(previous).length && keys.every(key => Object.is(item[key], previous[key]))) continue;
    }
    rows.set(item.id, item);
  }
  return rows.size === current.length && current.every(item => rows.get(item.id) === item) ? current : [...rows.values()];
}

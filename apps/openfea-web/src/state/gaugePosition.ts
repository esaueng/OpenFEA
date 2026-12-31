/** Where a value stands to its limit. At the limit it is one half, at twice as good two thirds, and it never leaves the scale. */
export function gaugePosition(value: number, limit: number, sense: "at_least" | "at_most"): number {
  if (value === Number.POSITIVE_INFINITY) return sense === "at_least" ? 1 : 0;
  const [good, needed] = sense === "at_least" ? [value, limit] : [limit, value];
  return good + needed > 0 ? good / (good + needed) : 0.5;
}

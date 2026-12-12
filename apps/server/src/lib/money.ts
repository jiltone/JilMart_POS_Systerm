// All money is rounded to whole cents at every step so totals never drift.
export function r2(n: unknown): number {
  const v = Number(n) || 0;
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

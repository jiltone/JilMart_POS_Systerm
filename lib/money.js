// All money is rounded to whole cents at every step so totals never drift.
function r2(n) {
  const v = Number(n) || 0;
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

module.exports = { r2 };

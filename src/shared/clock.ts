export function clockStyle(minutesWaiting: number): { pct: number; tone: 'amber' | 'red' } {
  // Formula: pct = min(100, k * sqrt(minutes))
  // At 30 min: 25%, so k = 25 / sqrt(30) ≈ 4.56
  const k = 25 / Math.sqrt(30);
  const pct = Math.min(100, Math.round(k * Math.sqrt(minutesWaiting)));

  const tone = minutesWaiting >= 60 ? 'red' : 'amber';

  return { pct, tone };
}

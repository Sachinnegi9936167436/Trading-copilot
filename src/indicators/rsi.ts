/**
 * Calculates Wilder's smoothed RSI series.
 */
export function calculateRsiSeries(closes: number[], period = 14): number[] {
  if (period <= 0) throw new Error('RSI period must be positive');
  if (closes.length <= period) {
    throw new Error(`Need at least ${period + 1} closes to calculate RSI(${period}), got ${closes.length}`);
  }

  const series: number[] = new Array(closes.length).fill(NaN);

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  series[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;

    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;

    series[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }

  return series;
}

export function calculateLatestRsi(closes: number[], period = 14): number {
  const series = calculateRsiSeries(closes, period);
  return series[series.length - 1];
}

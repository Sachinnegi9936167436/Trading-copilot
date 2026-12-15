/**
 * Calculates Exponential Moving Average (EMA) series using SMA seed for the first `period` values.
 */
export function calculateEmaSeries(values: number[], period: number): number[] {
  if (period <= 0) throw new Error('EMA period must be positive');
  if (values.length < period) {
    throw new Error(`Need at least ${period} values to calculate EMA(${period}), got ${values.length}`);
  }

  const k = 2 / (period + 1);
  const series: number[] = new Array(values.length).fill(NaN);

  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += values[i];
  }
  let ema = sum / period;
  series[period - 1] = ema;

  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    series[i] = ema;
  }

  return series;
}

export function calculateLatestEma(values: number[], period: number): number {
  const series = calculateEmaSeries(values, period);
  return series[series.length - 1];
}

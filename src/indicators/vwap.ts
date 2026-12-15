import type { Candle } from '../types/index.js';
import { getIstDateString, getIstMinutesOfDay } from '../utils/time.js';

const MARKET_OPEN_MINUTES_IST = 9 * 60 + 15; // 09:15 IST

/**
 * Computes intraday session VWAP series, resetting at 09:15 IST each trading day.
 */
export function calculateSessionVwapSeries(candles: Candle[]): number[] {
  const result: number[] = [];
  let currentSessionDate = '';
  let cumulativePv = 0;
  let cumulativeVol = 0;

  for (const candle of candles) {
    const dateIst = getIstDateString(candle.timestamp);
    const minutesIst = getIstMinutesOfDay(candle.timestamp);

    if (dateIst !== currentSessionDate && minutesIst >= MARKET_OPEN_MINUTES_IST) {
      currentSessionDate = dateIst;
      cumulativePv = 0;
      cumulativeVol = 0;
    } else if (dateIst !== currentSessionDate) {
      // Pre-market or date rollover before 09:15 IST resets accumulator
      currentSessionDate = dateIst;
      cumulativePv = 0;
      cumulativeVol = 0;
    }

    const typicalPrice = (candle.high + candle.low + candle.close) / 3;
    const vol = Math.max(0, candle.volume);
    cumulativePv += typicalPrice * vol;
    cumulativeVol += vol;

    result.push(cumulativeVol > 0 ? cumulativePv / cumulativeVol : typicalPrice);
  }

  return result;
}

export function calculateLatestVwap(candles: Candle[]): number {
  if (candles.length === 0) {
    throw new Error('Cannot calculate VWAP on empty candle array');
  }
  const series = calculateSessionVwapSeries(candles);
  return series[series.length - 1];
}

import type { Candle } from '../types/index.js';

export interface SwingPoints {
  swingHighs: number[];
  swingLows: number[];
  latestSwingHigh: number | null;
  latestSwingLow: number | null;
}

/**
 * Detects 5-bar pivot swing highs and swing lows (2 bars left, 2 bars right).
 */
export function detectSwingPivots5Bar(candles: Candle[]): SwingPoints {
  const swingHighs: number[] = [];
  const swingLows: number[] = [];

  for (let i = 2; i < candles.length - 2; i++) {
    const c = candles[i];
    const isSwingHigh =
      c.high > candles[i - 1].high &&
      c.high >= candles[i - 2].high &&
      c.high > candles[i + 1].high &&
      c.high >= candles[i + 2].high;

    if (isSwingHigh) {
      swingHighs.push(c.high);
    }

    const isSwingLow =
      c.low < candles[i - 1].low &&
      c.low <= candles[i - 2].low &&
      c.low < candles[i + 1].low &&
      c.low <= candles[i + 2].low;

    if (isSwingLow) {
      swingLows.push(c.low);
    }
  }

  return {
    swingHighs,
    swingLows,
    latestSwingHigh: swingHighs.length > 0 ? swingHighs[swingHighs.length - 1] : null,
    latestSwingLow: swingLows.length > 0 ? swingLows[swingLows.length - 1] : null,
  };
}

/**
 * Computes current candle volume divided by the 20-bar SMA of prior candle volumes.
 */
export function calculateVolumeRatio(
  candles: Candle[],
  lookback = 20,
): { avgVolume20: number; volumeRatio: number } {
  if (candles.length < 2) {
    const vol = candles[0]?.volume ?? 0;
    return { avgVolume20: vol, volumeRatio: vol > 0 ? 1 : 0 };
  }

  const current = candles[candles.length - 1];
  const startIdx = Math.max(0, candles.length - 1 - lookback);
  const priorSlice = candles.slice(startIdx, candles.length - 1);
  const avgVolume20 =
    priorSlice.reduce((sum, c) => sum + c.volume, 0) / Math.max(1, priorSlice.length);

  const volumeRatio = avgVolume20 > 0 ? current.volume / avgVolume20 : 0;
  return { avgVolume20, volumeRatio };
}

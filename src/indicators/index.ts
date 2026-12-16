import type { Candle, IndicatorSnapshot } from '../types/index.js';
import { calculateLatestVwap } from './vwap.js';
import { calculateLatestEma } from './ema.js';
import { calculateLatestRsi } from './rsi.js';
import { calculateVolumeRatio, detectSwingPivots5Bar } from './swing.js';

export { calculateSessionVwapSeries, calculateLatestVwap } from './vwap.js';
export { calculateEmaSeries, calculateLatestEma } from './ema.js';
export { calculateRsiSeries, calculateLatestRsi } from './rsi.js';
export { detectSwingPivots5Bar, calculateVolumeRatio } from './swing.js';
export {
  analyzeCandlePatterns,
  type CandlePatternAnalysis,
  type CandlePatternName,
} from './patterns.js';
export {
  calculateAdxAndAtr,
  calculateKeyLevels,
  evaluateHigherTimeframe15mTrend,
} from './marketStructure.js';

/** Minimum closed 5-minute candles required to compute EMA(50), RSI(14), VWAP, and 20-bar volume */
export const MIN_CANDLES_FOR_INDICATORS = 50;

export function computeIndicatorSnapshot(candles: Candle[]): IndicatorSnapshot {
  if (candles.length < MIN_CANDLES_FOR_INDICATORS) {
    throw new Error(
      `Need at least ${MIN_CANDLES_FOR_INDICATORS} candles to compute indicators, got ${candles.length}`,
    );
  }

  const closes = candles.map((c) => c.close);
  const vwap = calculateLatestVwap(candles);
  const ema20 = calculateLatestEma(closes, 20);
  const ema50 = calculateLatestEma(closes, 50);
  const rsi14 = calculateLatestRsi(closes, 14);
  const { avgVolume20, volumeRatio } = calculateVolumeRatio(candles, 20);
  const swings = detectSwingPivots5Bar(candles);

  return {
    vwap,
    ema20,
    ema50,
    rsi14,
    volumeRatio,
    avgVolume20,
    swingHigh5: swings.latestSwingHigh,
    swingLow5: swings.latestSwingLow,
    recentSwingHighs: swings.swingHighs.slice(-5),
    recentSwingLows: swings.swingLows.slice(-5),
  };
}

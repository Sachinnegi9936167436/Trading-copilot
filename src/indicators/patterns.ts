import type { Candle } from '../types/index.js';

export type CandlePatternName =
  | 'HAMMER'
  | 'BULLISH_ENGULFING'
  | 'MORNING_STAR'
  | 'BULLISH_MARUBOZU'
  | 'PIERCING_LINE'
  | 'SHOOTING_STAR'
  | 'BEARISH_ENGULFING'
  | 'EVENING_STAR'
  | 'BEARISH_MARUBOZU'
  | 'DARK_CLOUD_COVER'
  | 'DOJI';

export interface CandlePatternAnalysis {
  bullishPatterns: CandlePatternName[];
  bearishPatterns: CandlePatternName[];
  neutralPatterns: CandlePatternName[];
  bodyPct: number;
  upperWickPct: number;
  lowerWickPct: number;
  closePositionPct: number;
  hasUpperRejection: boolean;
  hasLowerRejection: boolean;
  strongBullClose: boolean;
  strongBearClose: boolean;
}

function candleStats(c: Candle) {
  const range = Math.max(c.high - c.low, 0.0001);
  const body = Math.abs(c.close - c.open);
  const upperWick = c.high - Math.max(c.open, c.close);
  const lowerWick = Math.min(c.open, c.close) - c.low;
  const isBullish = c.close > c.open;
  const isBearish = c.close < c.open;
  const bodyPct = body / range;
  const upperWickPct = upperWick / range;
  const lowerWickPct = lowerWick / range;
  const closePositionPct = (c.close - c.low) / range;

  return {
    range,
    body,
    upperWick,
    lowerWick,
    isBullish,
    isBearish,
    bodyPct,
    upperWickPct,
    lowerWickPct,
    closePositionPct,
  };
}

/**
 * Analyzes the latest 1–3 closed candles for classic price-action patterns and wick rejections.
 */
export function analyzeCandlePatterns(candles: Candle[]): CandlePatternAnalysis {
  const latest = candles[candles.length - 1];
  const prev1 = candles.length >= 2 ? candles[candles.length - 2] : null;
  const prev2 = candles.length >= 3 ? candles[candles.length - 3] : null;

  const cur = candleStats(latest);
  const bullishPatterns: CandlePatternName[] = [];
  const bearishPatterns: CandlePatternName[] = [];
  const neutralPatterns: CandlePatternName[] = [];

  // Single-candle patterns
  if (cur.bodyPct <= 0.12) {
    neutralPatterns.push('DOJI');
  }

  if (cur.lowerWick >= cur.body * 2 && cur.upperWick <= cur.body * 0.45 && cur.bodyPct <= 0.38 && cur.closePositionPct >= 0.6) {
    bullishPatterns.push('HAMMER');
  }

  if (cur.upperWick >= cur.body * 2 && cur.lowerWick <= cur.body * 0.45 && cur.bodyPct <= 0.38 && cur.closePositionPct <= 0.4) {
    bearishPatterns.push('SHOOTING_STAR');
  }

  if (cur.isBullish && cur.bodyPct >= 0.70 && cur.upperWickPct <= 0.15) {
    bullishPatterns.push('BULLISH_MARUBOZU');
  }

  if (cur.isBearish && cur.bodyPct >= 0.70 && cur.lowerWickPct <= 0.15) {
    bearishPatterns.push('BEARISH_MARUBOZU');
  }

  // Two-candle patterns
  if (prev1) {
    const p1 = candleStats(prev1);
    if (
      p1.isBearish &&
      cur.isBullish &&
      latest.open <= prev1.close &&
      latest.close >= prev1.open &&
      cur.body > p1.body
    ) {
      bullishPatterns.push('BULLISH_ENGULFING');
    }

    if (
      p1.isBullish &&
      cur.isBearish &&
      latest.open >= prev1.close &&
      latest.close <= prev1.open &&
      cur.body > p1.body
    ) {
      bearishPatterns.push('BEARISH_ENGULFING');
    }

    const p1Mid = (prev1.open + prev1.close) / 2;
    if (p1.isBearish && cur.isBullish && latest.open < prev1.close && latest.close > p1Mid && latest.close < prev1.open) {
      bullishPatterns.push('PIERCING_LINE');
    }
    if (p1.isBullish && cur.isBearish && latest.open > prev1.close && latest.close < p1Mid && latest.close > prev1.open) {
      bearishPatterns.push('DARK_CLOUD_COVER');
    }
  }

  // Three-candle patterns
  if (prev1 && prev2) {
    const p2 = candleStats(prev2);
    const p1 = candleStats(prev1);
    const p2Mid = (prev2.open + prev2.close) / 2;

    if (p2.isBearish && p2.bodyPct >= 0.45 && p1.bodyPct <= 0.3 && cur.isBullish && latest.close >= p2Mid) {
      bullishPatterns.push('MORNING_STAR');
    }
    if (p2.isBullish && p2.bodyPct >= 0.45 && p1.bodyPct <= 0.3 && cur.isBearish && latest.close <= p2Mid) {
      bearishPatterns.push('EVENING_STAR');
    }
  }

  return {
    bullishPatterns,
    bearishPatterns,
    neutralPatterns,
    bodyPct: Number(cur.bodyPct.toFixed(2)),
    upperWickPct: Number(cur.upperWickPct.toFixed(2)),
    lowerWickPct: Number(cur.lowerWickPct.toFixed(2)),
    closePositionPct: Number(cur.closePositionPct.toFixed(2)),
    hasUpperRejection: cur.upperWickPct >= 0.45 && cur.closePositionPct <= 0.45,
    hasLowerRejection: cur.lowerWickPct >= 0.45 && cur.closePositionPct >= 0.55,
    strongBullClose: cur.isBullish && cur.closePositionPct >= 0.65 && cur.bodyPct >= 0.40,
    strongBearClose: cur.isBearish && cur.closePositionPct <= 0.35 && cur.bodyPct >= 0.40,
  };
}

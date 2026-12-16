import type {
  Candle,
  ConfluenceReport,
  IndicatorSnapshot,
  TradeDirection,
} from '../types/index.js';
import {
  analyzeCandlePatterns,
  calculateEmaSeries,
  calculateKeyLevels,
  calculateRsiSeries,
  evaluateHigherTimeframe15mTrend,
} from '../indicators/index.js';
import { getIstMinutesOfDay } from '../utils/time.js';

export interface ConfluenceResult {
  allowed: boolean;
  rejectReason?: string;
  report: ConfluenceReport;
}

/**
 * Scores a directional setup (0-100) using multi-factor trader confluence:
 * Trend/VWAP alignment, EMA slope, RSI momentum, Candlestick price action,
 * Volume expansion, and Swing/Pullback structure.
 */
export function evaluateSetupConfluence(
  direction: TradeDirection,
  candles: Candle[],
  indicators: IndicatorSnapshot,
  isIndexSpot = false,
): ConfluenceResult {
  const latest = candles[candles.length - 1];
  const prev1 = candles.length >= 2 ? candles[candles.length - 2] : null;
  const patternInfo = analyzeCandlePatterns(candles);

  const closes = candles.map((c) => c.close);
  const ema20Series = calculateEmaSeries(closes, 20);
  const prevEma20 = ema20Series.length >= 2 ? ema20Series[ema20Series.length - 2] : indicators.ema20;
  const rsiSeries = calculateRsiSeries(closes, 14);
  const prevRsi = rsiSeries.length >= 2 ? rsiSeries[rsiSeries.length - 2] : indicators.rsi14;

  let score = 0;
  const reasons: string[] = [];
  const matchingPatterns =
    direction === 'LONG' ? patternInfo.bullishPatterns : patternInfo.bearishPatterns;
  const opposingPatterns =
    direction === 'LONG' ? patternInfo.bearishPatterns : patternInfo.bullishPatterns;

  // Hard price-action guards against obvious traps
  if (direction === 'LONG' && patternInfo.hasUpperRejection) {
    return {
      allowed: false,
      rejectReason: 'Rejected: strong upper wick rejection / shooting star warning on 5m close',
      report: { score: 0, grade: 'C', patterns: patternInfo.bearishPatterns, reasons: ['Upper wick rejection'] },
    };
  }
  if (direction === 'SHORT' && patternInfo.hasLowerRejection) {
    return {
      allowed: false,
      rejectReason: 'Rejected: strong lower wick rejection / hammer support on 5m close',
      report: { score: 0, grade: 'C', patterns: patternInfo.bullishPatterns, reasons: ['Lower wick rejection'] },
    };
  }
  if (opposingPatterns.length > 0 && matchingPatterns.length === 0) {
    return {
      allowed: false,
      rejectReason: `Rejected: opposing candle pattern (${opposingPatterns.join(', ')})`,
      report: { score: 0, grade: 'C', patterns: opposingPatterns, reasons: ['Opposing candle pattern'] },
    };
  }

  // Chop / sideways market filter (ADX < 18) & 15m higher-timeframe trend alignment & PDH/PDL clearance
  const keyLevels = calculateKeyLevels(candles, latest.timestamp);
  if (keyLevels.adx14 !== null && keyLevels.adx14 < 18) {
    return {
      allowed: false,
      rejectReason: `Rejected: choppy/sideways market (ADX ${keyLevels.adx14.toFixed(1)} < 18)`,
      report: { score: 0, grade: 'C', patterns: matchingPatterns, reasons: ['Low ADX (<18)'] },
    };
  }

  const htf = evaluateHigherTimeframe15mTrend(candles, direction);
  if (!htf.aligned) {
    return {
      allowed: false,
      rejectReason: `Rejected: ${htf.reason}`,
      report: { score: 0, grade: 'C', patterns: matchingPatterns, reasons: [htf.reason] },
    };
  }

  if (
    direction === 'LONG' &&
    keyLevels.pdh !== null &&
    latest.close < keyLevels.pdh &&
    (keyLevels.pdh - latest.close) / latest.close < 0.0015
  ) {
    return {
      allowed: false,
      rejectReason: `Rejected: too close to PDH resistance (${keyLevels.pdh.toFixed(2)})`,
      report: { score: 0, grade: 'C', patterns: matchingPatterns, reasons: ['Near PDH resistance'] },
    };
  }
  if (
    direction === 'SHORT' &&
    keyLevels.pdl !== null &&
    latest.close > keyLevels.pdl &&
    (latest.close - keyLevels.pdl) / latest.close < 0.0015
  ) {
    return {
      allowed: false,
      rejectReason: `Rejected: too close to PDL support (${keyLevels.pdl.toFixed(2)})`,
      report: { score: 0, grade: 'C', patterns: matchingPatterns, reasons: ['Near PDL support'] },
    };
  }

  // Overextension ("Don't Chase") guard: reject if price is > 2.0x ATR(14) away from EMA20
  if (keyLevels.atr14 !== null && keyLevels.atr14 > 0) {
    const distFromEma20 = Math.abs(latest.close - indicators.ema20);
    if (distFromEma20 > keyLevels.atr14 * 2.0) {
      const mult = (distFromEma20 / keyLevels.atr14).toFixed(1);
      return {
        allowed: false,
        rejectReason: `Rejected: overextended (${mult}x ATR from EMA20 — wait for pullback)`,
        report: { score: 0, grade: 'C', patterns: matchingPatterns, reasons: ['Overextended from EMA20'] },
      };
    }
  }

  // 1. Trend & EMA Structure (25 pts)
  const vwapAligned =
    direction === 'LONG' ? latest.close > indicators.vwap : latest.close < indicators.vwap;
  if (vwapAligned) {
    score += 10;
    reasons.push(direction === 'LONG' ? 'Above VWAP' : 'Below VWAP');
  } else if (isIndexSpot) {
    // Spot index has no volume-weighted VWAP; credit EMA20 proximity
    score += 5;
  }

  const emaAligned =
    direction === 'LONG'
      ? indicators.ema20 > indicators.ema50
      : indicators.ema20 < indicators.ema50;
  if (emaAligned) {
    score += 10;
    reasons.push(direction === 'LONG' ? 'EMA20 > EMA50' : 'EMA20 < EMA50');
  }

  const emaSloping =
    direction === 'LONG' ? indicators.ema20 > prevEma20 : indicators.ema20 < prevEma20;
  if (emaSloping) {
    score += 5;
    reasons.push('EMA20 sloping');
  }

  // 2. RSI Momentum (20 pts)
  const rsiSweetSpot =
    direction === 'LONG'
      ? indicators.rsi14 >= 55 && indicators.rsi14 <= 68
      : indicators.rsi14 >= 32 && indicators.rsi14 <= 45;
  if (rsiSweetSpot) {
    score += 15;
    reasons.push(`RSI ${indicators.rsi14.toFixed(1)}`);
  } else {
    score += 8;
  }

  const rsiTrending =
    direction === 'LONG' ? indicators.rsi14 >= prevRsi : indicators.rsi14 <= prevRsi;
  if (rsiTrending) {
    score += 5;
  }

  // 3. Candlestick Price Action (25 pts)
  if (matchingPatterns.length > 0) {
    score += 15;
    reasons.push(`Pattern: ${matchingPatterns.join('+')}`);
  }
  const strongClose =
    direction === 'LONG' ? patternInfo.strongBullClose : patternInfo.strongBearClose;
  if (strongClose) {
    score += 10;
    reasons.push('Strong directional close');
  } else if (patternInfo.neutralPatterns.includes('DOJI')) {
    score -= 10;
    reasons.push('Doji indecision');
  }

  // 4. Volume Confirmation (20 pts)
  if (isIndexSpot) {
    score += 12; // Spot index feeds often report 0 volume
  } else {
    if (indicators.volumeRatio >= 2.0) {
      score += 15;
      reasons.push(`Vol surge ${indicators.volumeRatio.toFixed(2)}x`);
    } else if (indicators.volumeRatio >= 1.5) {
      score += 12;
      reasons.push(`Vol ${indicators.volumeRatio.toFixed(2)}x`);
    } else if (indicators.volumeRatio >= 1.2) {
      score += 6;
    }

    if (prev1 && latest.volume > prev1.volume) {
      score += 5;
      reasons.push('Expanding vol');
    }
  }

  // 5. Key Structure / Breakout or Pullback Bounce (10 pts)
  const prevCandles = candles.slice(-6, -1);
  if (prevCandles.length > 0) {
    const prevHigh = Math.max(...prevCandles.map((c) => c.high));
    const prevLow = Math.min(...prevCandles.map((c) => c.low));
    const isBreakout =
      direction === 'LONG' ? latest.close > prevHigh : latest.close < prevLow;
    const isEmaBounce =
      direction === 'LONG'
        ? latest.low <= indicators.ema20 * 1.002 && latest.close > indicators.ema20
        : latest.high >= indicators.ema20 * 0.998 && latest.close < indicators.ema20;

    if (isBreakout) {
      score += 10;
      reasons.push('5-bar breakout');
    } else if (isEmaBounce) {
      score += 10;
      reasons.push('EMA20 pullback bounce');
    }
  }

  if (keyLevels.adx14 !== null && keyLevels.adx14 >= 25) {
    reasons.push(`ADX ${keyLevels.adx14.toFixed(1)}`);
  }
  if (direction === 'LONG' && keyLevels.orbHigh !== null && latest.close > keyLevels.orbHigh) {
    reasons.push('Above ORB High');
  } else if (direction === 'SHORT' && keyLevels.orbLow !== null && latest.close < keyLevels.orbLow) {
    reasons.push('Below ORB Low');
  }

  const clampedScore = Math.max(0, Math.min(100, score));
  const grade: ConfluenceReport['grade'] =
    clampedScore >= 85 ? 'A+' : clampedScore >= 70 ? 'A' : clampedScore >= 55 ? 'B' : 'C';

  if (clampedScore < 55) {
    return {
      allowed: false,
      rejectReason: `Low confluence score (${clampedScore}/100, Grade ${grade})`,
      report: { score: clampedScore, grade, patterns: matchingPatterns, reasons },
    };
  }

  // Lunch-hour chop guard (12:00–13:30 IST): require Grade A / A+ (>= 70)
  const istMins = getIstMinutesOfDay(latest.timestamp);
  if (istMins >= 12 * 60 && istMins < 13 * 60 + 30 && clampedScore < 70) {
    return {
      allowed: false,
      rejectReason: `Lunch-hour guard (12:00–13:30 IST): requires Grade A/A+ (>=70), got ${clampedScore}`,
      report: { score: clampedScore, grade, patterns: matchingPatterns, reasons },
    };
  }

  return {
    allowed: true,
    report: {
      score: clampedScore,
      grade,
      patterns: matchingPatterns,
      reasons,
    },
  };
}

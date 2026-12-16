import { describe, expect, it } from 'vitest';
import { analyzeCandlePatterns } from '../src/indicators/patterns.js';
import { evaluateSetupConfluence } from '../src/engine/confluence.js';
import type { Candle, IndicatorSnapshot } from '../src/types/index.js';

function makeCandle(
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 1000,
  idx = 0,
): Candle {
  return {
    timestamp: 1_700_000_000_000 + idx * 300_000,
    open,
    high,
    low,
    close,
    volume,
  };
}

describe('Candlestick Pattern Detector & Confluence', () => {
  it('detects Hammer and Shooting Star patterns', () => {
    const hammer = makeCandle(108, 110, 100, 109.5);
    const resHammer = analyzeCandlePatterns([hammer]);
    expect(resHammer.bullishPatterns).toContain('HAMMER');
    expect(resHammer.hasUpperRejection).toBe(false);

    const shootingStar = makeCandle(102, 112, 100, 100.5);
    const resStar = analyzeCandlePatterns([shootingStar]);
    expect(resStar.bearishPatterns).toContain('SHOOTING_STAR');
    expect(resStar.hasUpperRejection).toBe(true);
  });

  it('detects Bullish Engulfing and Bearish Engulfing', () => {
    const prevBear = makeCandle(105, 106, 101, 102, 1000, 0);
    const bullEngulf = makeCandle(101.5, 108, 101, 107.5, 2200, 1);
    expect(analyzeCandlePatterns([prevBear, bullEngulf]).bullishPatterns).toContain(
      'BULLISH_ENGULFING',
    );

    const prevBull = makeCandle(102, 106, 101, 105, 1000, 0);
    const bearEngulf = makeCandle(105.5, 106, 99, 100, 2200, 1);
    expect(analyzeCandlePatterns([prevBull, bearEngulf]).bearishPatterns).toContain(
      'BEARISH_ENGULFING',
    );
  });

  it('rejects LONG setup with strong upper rejection wick and scores clean breakout high', () => {
    const base: Candle[] = Array.from({ length: 55 }, (_, i) =>
      makeCandle(100 + i * 0.1, 101 + i * 0.1, 99.5 + i * 0.1, 100.5 + i * 0.1, 1000, i),
    );
    const indicators: IndicatorSnapshot = {
      vwap: 103,
      ema20: 104,
      ema50: 102,
      rsi14: 62,
      volumeRatio: 2.1,
      avgVolume20: 1000,
      swingHigh5: 105.5,
      swingLow5: 103.5,
      recentSwingHighs: [105.5],
      recentSwingLows: [103.5],
    };

    const rejected = evaluateSetupConfluence(
      'LONG',
      [...base, makeCandle(106, 115, 105.5, 106.5, 2500, 55)],
      indicators,
    );
    expect(rejected.allowed).toBe(false);

    const accepted = evaluateSetupConfluence(
      'LONG',
      [...base, makeCandle(105.5, 106.8, 105.4, 106.7, 2500, 55)],
      indicators,
    );
    expect(accepted.allowed).toBe(true);
    expect(accepted.report.score).toBeGreaterThanOrEqual(75);
    expect(accepted.report.patterns).toContain('BULLISH_MARUBOZU');
  });
});

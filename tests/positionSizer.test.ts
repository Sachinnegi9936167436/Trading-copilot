import { describe, it, expect } from 'vitest';
import { calculatePositionSizing } from '../src/engine/positionSizer.js';
import type { Candle, IndicatorSnapshot } from '../src/types/index.js';

function makeCandles(lows: number[], highs: number[]): Candle[] {
  const baseTs = Date.parse('2026-12-14T10:00:00+05:30');
  return lows.map((low, i) => ({
    timestamp: baseTs + i * 300_000,
    open: low + 1,
    high: highs[i],
    low,
    close: highs[i] - 0.5,
    volume: 10_000,
  }));
}

const baseIndicators: IndicatorSnapshot = {
  vwap: 795,
  ema20: 798,
  ema50: 792,
  rsi14: 60,
  volumeRatio: 1.8,
  avgVolume20: 10000,
  swingHigh5: null,
  swingLow5: 796,
  recentSwingHighs: [],
  recentSwingLows: [796],
};

describe('Position Sizer (₹50 risk / ₹10,000 capital)', () => {
  it('computes qty bounded by ₹50 risk and ₹10,000 capital', () => {
    const candles = makeCandles([797, 798, 796, 797, 798], [800, 801, 801, 802, 801]);
    // Entry 800, recent 5 low = 796 -> risk/share = ₹4 -> floor(50/4) = 12, floor(10000/800) = 12
    const res = calculatePositionSizing({
      direction: 'LONG',
      entryPrice: 800,
      candles,
      indicators: baseIndicators,
      totalCapital: 10000,
      maxRiskPerTrade: 50,
      minRiskReward: 2,
    });

    expect(res.valid).toBe(true);
    expect(res.qty).toBe(12);
    expect(res.stopLoss).toBe(796);
    expect(res.trailLevel).toBe(804);
    expect(res.targetPrice).toBe(808);
    expect(res.riskAmount).toBe(48);
  });

  it('rejects setup if qty < 1 (e.g. stock price > ₹10,000 or risk > ₹50)', () => {
    const candles = makeCandles([11900, 11950, 11920, 11940, 11960], [12010, 12020, 12000, 12010, 12050]);
    const res = calculatePositionSizing({
      direction: 'LONG',
      entryPrice: 12000,
      candles,
      indicators: { ...baseIndicators, vwap: 11950, swingLow5: 11900 },
      totalCapital: 10000,
      maxRiskPerTrade: 50,
      minRiskReward: 2,
    });

    expect(res.valid).toBe(false);
    expect(res.reason).toContain('qty is 0');
  });

  it('rejects setup if nearest swing resistance blocks 1:2 target', () => {
    const candles = makeCandles([797, 798, 796, 797, 798], [800, 801, 801, 802, 801]);
    const res = calculatePositionSizing({
      direction: 'LONG',
      entryPrice: 800,
      candles,
      indicators: {
        ...baseIndicators,
        recentSwingHighs: [805], // Blocks 1:2 target of 808
      },
      totalCapital: 10000,
      maxRiskPerTrade: 50,
      minRiskReward: 2,
    });

    expect(res.valid).toBe(false);
    expect(res.reason).toContain('blocks 1:2 target');
  });
});

import { describe, it, expect } from 'vitest';
import {
  calculateEmaSeries,
  calculateRsiSeries,
  calculateSessionVwapSeries,
  calculateVolumeRatio,
  detectSwingPivots5Bar,
} from '../src/indicators/index.js';
import type { Candle } from '../src/types/index.js';

describe('Technical Indicators', () => {
  it('resets session VWAP at 09:15 IST on a new trading day', () => {
    const day1_0915 = Date.parse('2026-12-14T09:15:00+05:30');
    const day1_0920 = Date.parse('2026-12-14T09:20:00+05:30');
    const day2_0915 = Date.parse('2026-12-15T09:15:00+05:30');

    const candles: Candle[] = [
      { timestamp: day1_0915, open: 100, high: 102, low: 98, close: 100, volume: 1000 },
      { timestamp: day1_0920, open: 100, high: 112, low: 108, close: 110, volume: 1000 },
      { timestamp: day2_0915, open: 200, high: 203, low: 197, close: 200, volume: 500 },
    ];

    const vwap = calculateSessionVwapSeries(candles);
    expect(vwap[0]).toBeCloseTo(100, 4);
    expect(vwap[1]).toBeCloseTo(105, 4);
    // Day 2 resets completely to Day 2's typical price (200)
    expect(vwap[2]).toBeCloseTo(200, 4);
  });

  it('calculates EMA(20) and EMA(50) accurately', () => {
    const constant = Array.from({ length: 60 }, () => 500);
    const ema20 = calculateEmaSeries(constant, 20);
    const ema50 = calculateEmaSeries(constant, 50);

    expect(ema20[19]).toBeCloseTo(500, 6);
    expect(ema20[59]).toBeCloseTo(500, 6);
    expect(ema50[49]).toBeCloseTo(500, 6);
    expect(ema50[59]).toBeCloseTo(500, 6);

    const trending = Array.from({ length: 60 }, (_, i) => 100 + i);
    const tEma20 = calculateEmaSeries(trending, 20);
    const tEma50 = calculateEmaSeries(trending, 50);
    expect(tEma20[59]).toBeGreaterThan(tEma50[59]);
  });

  it('calculates Wilder RSI(14) accurately', () => {
    // Strictly rising series -> RSI approaches 100
    const rising = Array.from({ length: 25 }, (_, i) => 100 + i * 2);
    const rsiUp = calculateRsiSeries(rising, 14);
    expect(rsiUp[24]).toBe(100);

    // Alternating +2 / -1 -> avgGain ~ 1, avgLoss ~ 0.5 -> RS ~ 2 -> RSI ~ 66.67
    const mixed: number[] = [100];
    for (let i = 1; i <= 40; i++) {
      mixed.push(mixed[i - 1] + (i % 2 === 1 ? 2 : -1));
    }
    const rsiMixed = calculateRsiSeries(mixed, 14);
    expect(rsiMixed[40]).toBeGreaterThan(55);
    expect(rsiMixed[40]).toBeLessThan(75);
  });

  it('detects 5-bar pivot swing highs/lows and volume ratio', () => {
    const baseTs = Date.parse('2026-12-14T09:15:00+05:30');
    const highs = [100, 102, 108, 103, 101, 100, 99, 98, 97, 96];
    const lows = [98, 99, 101, 97, 96, 94, 96, 98, 99, 98];
    const candles: Candle[] = highs.map((h, i) => ({
      timestamp: baseTs + i * 300_000,
      open: 100,
      high: h,
      low: lows[i],
      close: 100,
      volume: i === highs.length - 1 ? 3000 : 1000,
    }));

    const swings = detectSwingPivots5Bar(candles);
    expect(swings.latestSwingHigh).toBe(108);
    expect(swings.latestSwingLow).toBe(94);

    const vol = calculateVolumeRatio(candles, 20);
    expect(vol.avgVolume20).toBe(1000);
    expect(vol.volumeRatio).toBe(3);
  });
});

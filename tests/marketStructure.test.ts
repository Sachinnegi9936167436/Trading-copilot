import { describe, expect, it } from 'vitest';
import {
  calculateAdxAndAtr,
  calculateKeyLevels,
  evaluateHigherTimeframe15mTrend,
} from '../src/indicators/marketStructure.js';
import { evaluateEntrySetup } from '../src/engine/strategy.js';
import { evaluateSetupConfluence } from '../src/engine/confluence.js';
import { calculatePositionSizing } from '../src/engine/positionSizer.js';
import type { Candle, IndicatorSnapshot } from '../src/types/index.js';

describe('Market Structure: ADX/ATR, PDH/PDL, ORB, 15m HTF & Opening Guard', () => {
  it('computes ADX(14) and ATR(14) on trending candles', () => {
    const candles: Candle[] = Array.from({ length: 40 }, (_, i) => ({
      timestamp: Date.parse('2026-12-14T09:15:00+05:30') + i * 300_000,
      open: 100 + i * 0.5,
      high: 101 + i * 0.5,
      low: 99.5 + i * 0.5,
      close: 100.8 + i * 0.5,
      volume: 1000,
    }));

    const { adx14, atr14 } = calculateAdxAndAtr(candles, 14);
    expect(adx14).not.toBeNull();
    expect(adx14!).toBeGreaterThan(20);
    expect(atr14).not.toBeNull();
    expect(atr14!).toBeGreaterThan(1);
  });

  it('computes PDH/PDL and 09:15-09:30 IST ORB levels', () => {
    const prevDay1: Candle = {
      timestamp: Date.parse('2026-12-14T10:00:00+05:30'),
      open: 500,
      high: 512,
      low: 495,
      close: 505,
      volume: 1000,
    };
    const prevDay2: Candle = {
      timestamp: Date.parse('2026-12-14T14:00:00+05:30'),
      open: 505,
      high: 518,
      low: 492,
      close: 510,
      volume: 1000,
    };
    const orbBar1: Candle = {
      timestamp: Date.parse('2026-12-15T09:15:00+05:30'),
      open: 510,
      high: 515,
      low: 508,
      close: 513,
      volume: 1500,
    };
    const orbBar2: Candle = {
      timestamp: Date.parse('2026-12-15T09:25:00+05:30'),
      open: 513,
      high: 516,
      low: 507,
      close: 514,
      volume: 1500,
    };
    const laterBar: Candle = {
      timestamp: Date.parse('2026-12-15T10:00:00+05:30'),
      open: 514,
      high: 525,
      low: 500,
      close: 522,
      volume: 1200,
    };

    const levels = calculateKeyLevels([prevDay1, prevDay2, orbBar1, orbBar2, laterBar]);
    expect(levels.pdh).toBe(518);
    expect(levels.pdl).toBe(492);
    expect(levels.orbHigh).toBe(516);
    expect(levels.orbLow).toBe(507);
  });

  it('checks 15m higher-timeframe trend alignment', () => {
    // 75 x 5m bars = 25 x 15m bars trending up
    const upCandles: Candle[] = Array.from({ length: 75 }, (_, i) => ({
      timestamp: Date.parse('2026-12-14T09:15:00+05:30') + i * 300_000,
      open: 100 + i * 0.4,
      high: 100.8 + i * 0.4,
      low: 99.8 + i * 0.4,
      close: 100.6 + i * 0.4,
      volume: 1000,
    }));

    expect(evaluateHigherTimeframe15mTrend(upCandles, 'LONG').aligned).toBe(true);
    expect(evaluateHigherTimeframe15mTrend(upCandles, 'SHORT').aligned).toBe(false);
  });

  it('blocks entries during 09:15-09:24 IST opening-bell whipsaw window', () => {
    const base = Date.parse('2026-12-15T09:20:00+05:30');
    const candles: Candle[] = Array.from({ length: 55 }, (_, i) => ({
      timestamp: base - (54 - i) * 300_000,
      open: 100 + i * 0.2,
      high: 101 + i * 0.2,
      low: 99.5 + i * 0.2,
      close: 100.8 + i * 0.2,
      volume: 2000,
    }));

    const res = evaluateEntrySetup(
      'NSE:SBIN-EQ',
      'SBIN',
      candles,
      { severity: 'CLEAR', source: 'NONE', reason: 'Clear' },
      { totalCapital: 10000, maxRiskPerTrade: 50, minRiskReward: 2 },
    );

    expect(res.setup).toBeNull();
    expect(res.rejectedReason).toContain('Opening-bell whipsaw guard');
  });

  it('rejects overextended entries (>2.0x ATR from EMA20) and counter-NIFTY stock signals', () => {
    const baseTime = Date.parse('2026-12-15T10:30:00+05:30');
    // Slight zig-zag uptrend so RSI stays in 55..70 while EMA20 > EMA50
    let price = 100;
    const candles: Candle[] = Array.from({ length: 55 }, (_, i) => {
      const delta = i % 2 === 0 ? -0.12 : 0.24;
      const open = price;
      price = Number((price + delta).toFixed(2));
      return {
        timestamp: baseTime - (54 - i) * 300_000,
        open,
        high: Number((Math.max(open, price) + 0.4).toFixed(2)),
        low: Number((Math.min(open, price) - 0.4).toFixed(2)),
        close: price,
        volume: i === 54 ? 4000 : 2000,
      };
    });

    const indicators: IndicatorSnapshot = {
      vwap: 105,
      ema20: 106,
      ema50: 103,
      rsi14: 62,
      volumeRatio: 2.0,
      avgVolume20: 1000,
      swingHigh5: 111.5,
      swingLow5: 109,
      recentSwingHighs: [111.5],
      recentSwingLows: [109],
    };

    // Overextended candle: close 120 vs ema20 106 with ATR ~1.5 -> >2x ATR
    const overextended = evaluateSetupConfluence(
      'LONG',
      [
        ...candles,
        {
          timestamp: baseTime + 300_000,
          open: 118,
          high: 120.2,
          low: 117.8,
          close: 120,
          volume: 2500,
        },
      ],
      indicators,
    );
    expect(overextended.allowed).toBe(false);
    expect(overextended.rejectReason).toContain('overextended');

    // Broad market NIFTY bearish blocks equity LONG
    const niftyBlocked = evaluateEntrySetup(
      'NSE:SBIN-EQ',
      'SBIN',
      candles,
      { severity: 'CLEAR', source: 'NONE', reason: 'Clear' },
      { totalCapital: 10000, maxRiskPerTrade: 50, minRiskReward: 2 },
      false,
      false,
      { niftyTrend: 'BEARISH' },
    );
    expect(niftyBlocked.setup).toBeNull();
    expect(niftyBlocked.rejectedReason).toContain('NIFTY50 is bearish');
  });

  it('enforces minimum 0.8x ATR(14) stop-loss floor in positionSizer', () => {
    const baseTime = Date.parse('2026-12-15T11:00:00+05:30');
    const candles: Candle[] = Array.from({ length: 30 }, (_, i) => ({
      timestamp: baseTime + i * 300_000,
      open: 200,
      high: 203,
      low: 199, // range ~4 -> ATR ~4 -> 0.8*ATR ~3.2
      close: 201,
      volume: 1000,
    }));
    // Last 5 bars have very tight low 200.5 vs entry 201 (only 0.5 diff, < 0.8*ATR)
    for (let i = 25; i < 30; i++) {
      candles[i] = { ...candles[i], open: 200.8, high: 201.2, low: 200.5, close: 201 };
    }

    const res = calculatePositionSizing({
      direction: 'LONG',
      entryPrice: 201,
      candles,
      indicators: {
        vwap: 200.5,
        ema20: 200.5,
        ema50: 199,
        rsi14: 60,
        volumeRatio: 1.8,
        avgVolume20: 1000,
        swingHigh5: null,
        swingLow5: null,
        recentSwingHighs: [],
        recentSwingLows: [],
      },
      totalCapital: 10000,
      maxRiskPerTrade: 50,
      minRiskReward: 2,
    });

    expect(res.valid).toBe(true);
    expect(201 - res.stopLoss!).toBeGreaterThanOrEqual(2.0);
  });
});

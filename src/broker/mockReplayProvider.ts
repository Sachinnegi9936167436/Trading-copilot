import type { Candle, Tick } from '../types/index.js';
import type { MarketDataHandlers, MarketDataProvider } from './types.js';

export type ReplayScenario = 'trending_win' | 'choppy_stopout' | 'news_shock_exit';

/**
 * Offline replay provider for testing full lifecycle without live market hours.
 */
export class MockReplayProvider implements MarketDataProvider {
  readonly name = 'MOCK_REPLAY';
  private handlers: MarketDataHandlers | null = null;
  private activeSymbols: string[] = [];
  private stopped = false;

  constructor(
    private readonly scenario: ReplayScenario = 'trending_win',
    private readonly tickDelayMs = 15,
  ) {}

  /**
   * Generates 55 deterministic 5-minute warmup candles starting at 09:15 IST
   * so EMA(20), EMA(50), RSI(14), VWAP, and 20-bar volume are ready.
   */
  async getHistorical5mCandles(_symbol: string, count = 55): Promise<Candle[]> {
    // 2026-12-14 09:15:00 IST = 2026-12-14T03:45:00Z
    const sessionStart = Date.parse('2026-12-14T09:15:00+05:30');
    const candles: Candle[] = [];

    // Build `count` bars that trend gently up, consolidate flat near ~799.5,
    // so EMA20 > EMA50, Close > VWAP, RSI ~52-58, and no swing high blocks 810.5.
    let price = 788;
    const flatStart = Math.max(10, count - 15);
    for (let i = 0; i < count; i++) {
      const ts = sessionStart + i * 5 * 60_000;
      let delta = 0;
      if (i < flatStart) {
        delta = (799.5 - price) / (flatStart - i);
      } else {
        // Oscillate symmetrically so RSI(14) sits near ~50 before breakout
        delta = i % 2 === 0 ? 0.35 : -0.35;
      }
      const open = Number(price.toFixed(2));
      const close = Number((price + delta).toFixed(2));
      const high = Number((Math.max(open, close) + 0.3).toFixed(2));
      const low = Number((Math.min(open, close) - 0.3).toFixed(2));
      const volume = 10_000 + (i % 5) * 600;

      candles.push({ timestamp: ts, open, high, low, close, volume });
      price = close;
    }

    return candles;
  }

  async subscribe(symbols: string[], handlers: MarketDataHandlers): Promise<void> {
    this.activeSymbols = [...symbols];
    this.handlers = handlers;
    this.stopped = false;
  }

  /**
   * Runs the configured scenario synchronously/asynchronously with realistic 5m candles + ticks.
   */
  async runScenario(symbol: string): Promise<void> {
    if (!this.handlers) {
      throw new Error('MockReplayProvider.subscribe must be called before runScenario');
    }

    const baseTs = Date.parse('2026-12-14T13:50:00+05:30');

    // Breakout 5m candle: Close > VWAP, EMA20 > EMA50, RSI in [55, 70], Volume >= 1.5x 20-avg
    const breakoutCandle: Candle = {
      timestamp: baseTs,
      open: 799.5,
      high: 801.0,
      low: 799.1,
      close: 800.6,
      volume: 28_000, // ~2.5x avg ~11,200
    };

    await this.emit1mWarmup(symbol, baseTs - 20 * 60_000);
    await this.handlers.onCandle5mClosed?.(symbol, breakoutCandle);
    await this.sleep(this.tickDelayMs);

    if (this.stopped) return;

    if (this.scenario === 'trending_win') {
      // Entry 800.6, SL ~798.85 (risk ~1.75, qty=12), 1:1 Trail ~802.35, 1:2 Target ~804.10
      const ticks = [800.8, 801.5, 802.5, 803.4, 804.3];
      for (let i = 0; i < ticks.length; i++) {
        if (this.stopped) break;
        await this.emitTick(symbol, ticks[i], baseTs + (i + 1) * 30_000);
      }
      return;
    }

    if (this.scenario === 'choppy_stopout') {
      // Entry 800.6, SL ~798.85 -> drifts down and breaches SL
      const ticks = [800.4, 799.8, 799.2, 798.6];
      for (let i = 0; i < ticks.length; i++) {
        if (this.stopped) break;
        await this.emitTick(symbol, ticks[i], baseTs + (i + 1) * 30_000);
      }
      return;
    }

    if (this.scenario === 'news_shock_exit') {
      // Entry 800.6, then sudden 1m candle with huge range (> 2.5x 20-bar avg range of ~1.0)
      await this.emitTick(symbol, 800.8, baseTs + 30_000);
      const shockCandle1m: Candle = {
        timestamp: baseTs + 60_000,
        open: 800.8,
        high: 801.0,
        low: 797.5,
        close: 797.8,
        volume: 45_000,
      };
      await this.handlers.onCandle1mClosed?.(symbol, shockCandle1m);
    }
  }

  private async emit1mWarmup(symbol: string, startTs: number): Promise<void> {
    for (let i = 0; i < 20; i++) {
      await this.handlers?.onCandle1mClosed?.(symbol, {
        timestamp: startTs + i * 60_000,
        open: 798.5,
        high: 799.3,
        low: 798.3,
        close: 799.0,
        volume: 2000,
      });
    }
  }

  private async emitTick(symbol: string, ltp: number, timestamp: number): Promise<void> {
    const tick: Tick = { symbol, ltp, timestamp };
    await this.handlers?.onTick(tick);
    await this.sleep(this.tickDelayMs);
  }

  private sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async unsubscribeAll(): Promise<void> {
    this.activeSymbols = [];
  }

  async disconnect(): Promise<void> {
    this.stopped = true;
    await this.unsubscribeAll();
  }
}

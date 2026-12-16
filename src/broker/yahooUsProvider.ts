import type { Candle, Tick } from '../types/index.js';
import type { MarketDataHandlers, MarketDataProvider } from './types.js';

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: { regularMarketPrice?: number; regularMarketTime?: number };
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>;
          high?: Array<number | null>;
          low?: Array<number | null>;
          close?: Array<number | null>;
          volume?: Array<number | null>;
        }>;
      };
    }>;
    error?: { description?: string } | null;
  };
}

/**
 * Live US Stocks & ETFs MarketDataProvider using Yahoo Finance public chart API.
 * No API key required. Polls every 5s for live ticks and 1m/5m candle closes.
 */
export class YahooUsProvider implements MarketDataProvider {
  readonly name = 'YAHOO_US';
  private pollTimer: NodeJS.Timeout | null = null;
  private activeSymbol: string | null = null;
  private handlers: MarketDataHandlers | null = null;
  private lastClosed5mTs = 0;
  private lastClosed1mTs = 0;

  async getHistorical5mCandles(symbol: string, count = 100): Promise<Candle[]> {
    const sliced = await this.getHistoricalCandles(symbol, 5, count);
    this.lastClosed5mTs = sliced[sliced.length - 1].timestamp;
    return sliced;
  }

  async getHistoricalCandles(
    symbol: string,
    timeframeMinutes: number,
    count = 120,
  ): Promise<Candle[]> {
    const intervalMap: Record<number, { interval: string; range: string; aggregateFrom5m?: boolean }> = {
      1: { interval: '1m', range: '2d' },
      5: { interval: '5m', range: '5d' },
      10: { interval: '5m', range: '5d', aggregateFrom5m: true },
      15: { interval: '15m', range: '10d' },
      30: { interval: '30m', range: '15d' },
      60: { interval: '60m', range: '1mo' },
    };
    const cfg = intervalMap[timeframeMinutes] ?? intervalMap[5];
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${cfg.interval}&range=${cfg.range}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!res.ok) {
      throw new Error(`Yahoo Finance HTTP ${res.status} for ${symbol}`);
    }

    const data = (await res.json()) as YahooChartResponse;
    const result = data.chart?.result?.[0];
    if (!result || !result.timestamp || !result.indicators?.quote?.[0]) {
      const errDesc = data.chart?.error?.description ?? 'Invalid US ticker or no data';
      throw new Error(`Yahoo Finance error for ${symbol}: ${errDesc}`);
    }

    const timestamps = result.timestamp;
    const q = result.indicators.quote[0];
    const candles: Candle[] = [];

    for (let i = 0; i < timestamps.length; i++) {
      const open = q.open?.[i];
      const high = q.high?.[i];
      const low = q.low?.[i];
      const close = q.close?.[i];
      const volume = q.volume?.[i] ?? 0;
      if (open == null || high == null || low == null || close == null) continue;

      candles.push({
        timestamp: timestamps[i] * 1000,
        open: Number(open.toFixed(2)),
        high: Number(high.toFixed(2)),
        low: Number(low.toFixed(2)),
        close: Number(close.toFixed(2)),
        volume,
      });
    }

    if (candles.length === 0) {
      throw new Error(`No ${timeframeMinutes}m candles returned for ${symbol}`);
    }

    if (!cfg.aggregateFrom5m) {
      return candles.slice(-count);
    }

    // Aggregate 5m candles into 10m buckets
    const buckets = new Map<number, Candle>();
    const bucketMs = 10 * 60_000;
    for (const c of candles) {
      const bucketTs = Math.floor(c.timestamp / bucketMs) * bucketMs;
      const existing = buckets.get(bucketTs);
      if (!existing) {
        buckets.set(bucketTs, { ...c, timestamp: bucketTs });
      } else {
        existing.high = Math.max(existing.high, c.high);
        existing.low = Math.min(existing.low, c.low);
        existing.close = c.close;
        existing.volume += c.volume;
      }
    }
    return Array.from(buckets.values())
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(-count);
  }

  async subscribe(symbols: string[], handlers: MarketDataHandlers): Promise<void> {
    await this.unsubscribeAll();
    if (symbols.length === 0) return;

    this.activeSymbol = symbols[0];
    this.handlers = handlers;

    const poll = async () => {
      if (!this.activeSymbol || !this.handlers) return;
      try {
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(this.activeSymbol)}?interval=1m&range=1d`;
        const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (!res.ok) return;

        const data = (await res.json()) as YahooChartResponse;
        const result = data.chart?.result?.[0];
        const ltp = result?.meta?.regularMarketPrice;
        const regTime = result?.meta?.regularMarketTime;

        if (typeof ltp === 'number') {
          const tick: Tick = {
            symbol: this.activeSymbol,
            ltp: Number(ltp.toFixed(2)),
            timestamp: (regTime ?? Math.floor(Date.now() / 1000)) * 1000,
          };
          await this.handlers.onTick(tick);
        }

        // Check for newly closed 1m bar
        const tsList = result?.timestamp ?? [];
        const q = result?.indicators?.quote?.[0];
        if (tsList.length >= 2 && q) {
          const prevIdx = tsList.length - 2;
          const barTs = tsList[prevIdx] * 1000;
          if (barTs > this.lastClosed1mTs) {
            const o = q.open?.[prevIdx];
            const h = q.high?.[prevIdx];
            const l = q.low?.[prevIdx];
            const c = q.close?.[prevIdx];
            const v = q.volume?.[prevIdx] ?? 0;
            if (o != null && h != null && l != null && c != null) {
              this.lastClosed1mTs = barTs;
              await this.handlers.onCandle1mClosed?.(this.activeSymbol, {
                timestamp: barTs,
                open: Number(o.toFixed(2)),
                high: Number(h.toFixed(2)),
                low: Number(l.toFixed(2)),
                close: Number(c.toFixed(2)),
                volume: v,
              });
            }
          }
        }

        // Check for newly closed 5m bar
        const candles5m = await this.getHistorical5mCandles(this.activeSymbol, 3);
        if (candles5m.length >= 2) {
          const closed5m = candles5m[candles5m.length - 2];
          if (closed5m.timestamp > this.lastClosed5mTs) {
            this.lastClosed5mTs = closed5m.timestamp;
            await this.handlers.onCandle5mClosed?.(this.activeSymbol, closed5m);
          }
        }
      } catch (err) {
        await this.handlers?.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    };

    await poll();
    this.pollTimer = setInterval(() => void poll(), 5000);
  }

  async unsubscribeAll(): Promise<void> {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.activeSymbol = null;
  }

  async disconnect(): Promise<void> {
    await this.unsubscribeAll();
  }
}

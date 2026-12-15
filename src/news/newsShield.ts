import type { Candle, NewsStatus } from '../types/index.js';
import type { CopilotStore } from '../db/index.js';
import { MacroCalendarLayer } from './macroCalendar.js';
import { RssPollerLayer, type RssNewsItem } from './rssPoller.js';
import { VolatilityShockLayer } from './volatilityShock.js';

export class NewsShield {
  readonly macro: MacroCalendarLayer;
  readonly rss: RssPollerLayer;
  readonly volatility: VolatilityShockLayer;

  constructor(
    db: CopilotStore,
    options?: {
      macroEventsPath?: string;
      onRssAlert?: (item: RssNewsItem) => void | Promise<void>;
    },
  ) {
    this.macro = new MacroCalendarLayer(options?.macroEventsPath);
    this.rss = new RssPollerLayer(db, options?.onRssAlert);
    this.volatility = new VolatilityShockLayer();
  }

  startRssPolling(intervalMs = 60_000): void {
    this.rss.start(intervalMs);
  }

  stopRssPolling(): void {
    this.rss.stop();
  }

  setWatchedSymbol(rawSymbol: string | null): void {
    this.rss.setWatchedSymbol(rawSymbol);
  }

  record1mCandle(symbol: string, candle: Candle): { shocked: boolean; reason?: string } {
    return this.volatility.record1mCandle(symbol, candle);
  }

  evaluate(symbol: string, nowMs: number = Date.now()): NewsStatus {
    const macroStatus = this.macro.evaluate(nowMs);
    if (macroStatus.severity === 'BLOCK') return macroStatus;

    const shockStatus = this.volatility.evaluate(symbol, nowMs);
    if (shockStatus.severity === 'BLOCK') return shockStatus;

    const rssStatus = this.rss.getActiveSeverity(nowMs);
    if (rssStatus.severity === 'BLOCK') {
      return {
        severity: 'BLOCK',
        source: 'RSS_FEED',
        reason: rssStatus.reason,
        blockedUntil: rssStatus.blockedUntil,
      };
    }

    if (rssStatus.severity === 'CAUTION') {
      return {
        severity: 'CAUTION',
        source: 'RSS_FEED',
        reason: rssStatus.reason,
        blockedUntil: rssStatus.blockedUntil,
      };
    }

    return {
      severity: 'CLEAR',
      source: 'NONE',
      reason: 'All 3 News Shield layers CLEAR',
    };
  }
}

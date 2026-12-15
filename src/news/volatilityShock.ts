import type { Candle, NewsStatus } from '../types/index.js';

const COOLDOWN_MS = 15 * 60_000; // 15-minute BLOCK cooldown
const SHOCK_MULTIPLIER = 2.5;
const LOOKBACK_BARS = 20;

export class VolatilityShockLayer {
  private readonly rangesBySymbol = new Map<string, number[]>();
  private readonly cooldownUntilBySymbol = new Map<string, { until: number; reason: string }>();

  /**
   * Records a closed 1-minute candle and returns true if a >2.5x range shock occurred.
   */
  record1mCandle(symbol: string, candle: Candle): { shocked: boolean; reason?: string } {
    const range = Math.max(0, candle.high - candle.low);
    const history = this.rangesBySymbol.get(symbol) ?? [];

    let shocked = false;
    let reason: string | undefined;

    if (history.length >= LOOKBACK_BARS) {
      const recent = history.slice(-LOOKBACK_BARS);
      const avgRange = recent.reduce((sum, r) => sum + r, 0) / recent.length;

      if (avgRange > 0 && range > SHOCK_MULTIPLIER * avgRange) {
        shocked = true;
        reason = `1m candle range ₹${range.toFixed(2)} > ${SHOCK_MULTIPLIER}x 20-bar avg (₹${avgRange.toFixed(2)})`;
        this.cooldownUntilBySymbol.set(symbol, {
          until: candle.timestamp + COOLDOWN_MS,
          reason,
        });
      }
    }

    history.push(range);
    if (history.length > 50) {
      history.shift();
    }
    this.rangesBySymbol.set(symbol, history);

    return { shocked, reason };
  }

  evaluate(symbol: string, nowMs: number = Date.now()): NewsStatus {
    const cooldown = this.cooldownUntilBySymbol.get(symbol);
    if (cooldown && nowMs < cooldown.until) {
      return {
        severity: 'BLOCK',
        source: 'PRICE_SHOCK',
        reason: cooldown.reason,
        blockedUntil: cooldown.until,
      };
    }
    return {
      severity: 'CLEAR',
      source: 'NONE',
      reason: 'No 1m volatility shock active',
    };
  }
}

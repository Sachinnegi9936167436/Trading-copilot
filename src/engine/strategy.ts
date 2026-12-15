import crypto from 'node:crypto';
import type {
  Candle,
  IndicatorSnapshot,
  NewsStatus,
  TradeDirection,
  TradeSetup,
} from '../types/index.js';
import { computeIndicatorSnapshot, MIN_CANDLES_FOR_INDICATORS } from '../indicators/index.js';
import { calculatePositionSizing } from './positionSizer.js';
import { calculateFyersIntradayFees } from './fees.js';

export interface StrategyConfig {
  totalCapital: number;
  maxRiskPerTrade: number;
  minRiskReward: number;
}

export interface StrategyEvaluation {
  setup: TradeSetup | null;
  rejectedReason?: string;
  indicators?: IndicatorSnapshot;
}

/**
 * Evaluates closed 5-minute candles against Long & Short intraday entry rules.
 */
export function evaluateEntrySetup(
  symbol: string,
  rawSymbol: string,
  candles: Candle[],
  newsStatus: NewsStatus,
  config: StrategyConfig,
  isOption = false,
  isIndexSpot = false,
): StrategyEvaluation {
  if (candles.length < MIN_CANDLES_FOR_INDICATORS) {
    return {
      setup: null,
      rejectedReason: `Warming up indicators (${candles.length}/${MIN_CANDLES_FOR_INDICATORS} 5m candles)`,
    };
  }

  if (newsStatus.severity === 'BLOCK') {
    return {
      setup: null,
      rejectedReason: `News Shield BLOCK: ${newsStatus.reason}`,
    };
  }

  const indicators = computeIndicatorSnapshot(candles);
  const latest = candles[candles.length - 1];
  const { vwap, ema20, ema50, rsi14, volumeRatio } = indicators;

  const isLong = isIndexSpot
    ? latest.close > ema20 && ema20 > ema50 && rsi14 >= 55 && rsi14 <= 70
    : latest.close > vwap &&
      ema20 > ema50 &&
      rsi14 >= 55 &&
      rsi14 <= 70 &&
      volumeRatio >= 1.5;

  // Short setup applies to equity intraday and index spot PUT signals (not option buying)
  const isShort = isIndexSpot
    ? latest.close < ema20 && ema20 < ema50 && rsi14 >= 30 && rsi14 <= 45
    : !isOption &&
      latest.close < vwap &&
      ema20 < ema50 &&
      rsi14 >= 30 &&
      rsi14 <= 45 &&
      volumeRatio >= 1.5;

  if (!isLong && !isShort) {
    return {
      setup: null,
      indicators,
      rejectedReason: 'No CALL/PUT entry criteria met on closed 5m candle',
    };
  }

  const direction: TradeDirection = isLong ? 'LONG' : 'SHORT';
  const entryPrice = latest.close;

  if (isIndexSpot) {
    const last5 = candles.slice(-5);
    const stopLoss =
      direction === 'LONG'
        ? Math.min(...last5.map((c) => c.low))
        : Math.max(...last5.map((c) => c.high));
    const riskPerPoint = Math.abs(entryPrice - stopLoss);
    if (riskPerPoint <= 0) {
      return { setup: null, indicators, rejectedReason: 'Spot index SL distance is zero' };
    }
    const trailLevel = Number(
      (direction === 'LONG' ? entryPrice + riskPerPoint : entryPrice - riskPerPoint).toFixed(2),
    );
    const targetPrice = Number(
      (
        direction === 'LONG'
          ? entryPrice + riskPerPoint * config.minRiskReward
          : entryPrice - riskPerPoint * config.minRiskReward
      ).toFixed(2),
    );
    const setup: TradeSetup = {
      id: crypto.randomUUID(),
      symbol,
      rawSymbol,
      direction,
      entryPrice,
      stopLoss: Number(stopLoss.toFixed(2)),
      trailLevel,
      targetPrice,
      qty: 1,
      riskAmount: Number(riskPerPoint.toFixed(2)),
      rewardAmount: Number((riskPerPoint * config.minRiskReward).toFixed(2)),
      estimatedCharges: calculateFyersIntradayFees(0, 0, 0, direction),
      createdAt: latest.timestamp,
      indicators,
    };
    return { setup, indicators };
  }

  const sizing = calculatePositionSizing({
    direction,
    entryPrice,
    candles,
    indicators,
    totalCapital: config.totalCapital,
    maxRiskPerTrade: config.maxRiskPerTrade,
    minRiskReward: config.minRiskReward,
  });

  if (!sizing.valid || !sizing.qty || !sizing.stopLoss || !sizing.targetPrice || !sizing.trailLevel) {
    return {
      setup: null,
      indicators,
      rejectedReason: sizing.reason ?? 'Position sizing rejected',
    };
  }

  const estimatedCharges = calculateFyersIntradayFees(
    entryPrice,
    sizing.targetPrice,
    sizing.qty,
    direction,
  );

  const setup: TradeSetup = {
    id: crypto.randomUUID(),
    symbol,
    rawSymbol,
    direction,
    entryPrice,
    stopLoss: sizing.stopLoss,
    trailLevel: sizing.trailLevel,
    targetPrice: sizing.targetPrice,
    qty: sizing.qty,
    riskAmount: sizing.riskAmount!,
    rewardAmount: sizing.rewardAmount!,
    estimatedCharges,
    createdAt: latest.timestamp,
    indicators,
  };

  return { setup, indicators };
}

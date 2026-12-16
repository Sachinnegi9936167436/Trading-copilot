import type { Candle, IndicatorSnapshot, TradeDirection } from '../types/index.js';
import { calculateAdxAndAtr } from '../indicators/marketStructure.js';

export interface PositionSizingInput {
  direction: TradeDirection;
  entryPrice: number;
  candles: Candle[];
  indicators: IndicatorSnapshot;
  totalCapital: number;
  maxRiskPerTrade: number;
  minRiskReward: number;
}

export interface PositionSizingResult {
  valid: boolean;
  reason?: string;
  stopLoss?: number;
  trailLevel?: number;
  targetPrice?: number;
  qty?: number;
  riskPerShare?: number;
  riskAmount?: number;
  rewardAmount?: number;
}

function roundTick(price: number): number {
  return Math.round(price * 100) / 100;
}

/**
 * Computes stop-loss (recent 5-candle swing low/high or VWAP),
 * position size bounded by MAX_RISK_PER_TRADE and TOTAL_CAPITAL,
 * and verifies 1:2 R:R clearance against nearest swing resistance/support.
 */
export function calculatePositionSizing(input: PositionSizingInput): PositionSizingResult {
  const {
    direction,
    entryPrice,
    candles,
    indicators,
    totalCapital,
    maxRiskPerTrade,
    minRiskReward,
  } = input;

  if (entryPrice <= 0) {
    return { valid: false, reason: 'Entry price must be positive' };
  }

  const last5 = candles.slice(-5);
  const recent5Low = Math.min(...last5.map((c) => c.low));
  const recent5High = Math.max(...last5.map((c) => c.high));

  let stopLoss: number;
  if (direction === 'LONG') {
    const candidates = [recent5Low];
    if (indicators.swingLow5 !== null && indicators.swingLow5 < entryPrice) {
      candidates.push(indicators.swingLow5);
    }
    if (indicators.vwap < entryPrice) {
      candidates.push(indicators.vwap);
    }
    // Use the tightest valid structural SL among recent 5-bar low / swing low / VWAP below entry,
    // preferring recent 5-candle swing low if below entry, else VWAP.
    const validBelow = candidates.filter((p) => p < entryPrice);
    if (validBelow.length === 0) {
      return { valid: false, reason: 'No valid stop-loss level below entry' };
    }
    stopLoss = roundTick(recent5Low < entryPrice ? recent5Low : Math.max(...validBelow));
  } else {
    const candidates = [recent5High];
    if (indicators.swingHigh5 !== null && indicators.swingHigh5 > entryPrice) {
      candidates.push(indicators.swingHigh5);
    }
    if (indicators.vwap > entryPrice) {
      candidates.push(indicators.vwap);
    }
    const validAbove = candidates.filter((p) => p > entryPrice);
    if (validAbove.length === 0) {
      return { valid: false, reason: 'No valid stop-loss level above entry' };
    }
    stopLoss = roundTick(recent5High > entryPrice ? recent5High : Math.min(...validAbove));
  }

  const { atr14 } = calculateAdxAndAtr(candles, 14);
  if (atr14 !== null && atr14 > 0) {
    const minSlDist = atr14 * 0.8;
    if (direction === 'LONG' && entryPrice - stopLoss < minSlDist) {
      stopLoss = roundTick(entryPrice - minSlDist);
    } else if (direction === 'SHORT' && stopLoss - entryPrice < minSlDist) {
      stopLoss = roundTick(entryPrice + minSlDist);
    }
  }

  const riskPerShare = Math.abs(entryPrice - stopLoss);
  if (riskPerShare <= 0) {
    return { valid: false, reason: 'Stop-loss distance is zero' };
  }

  const qtyByRisk = Math.floor(maxRiskPerTrade / riskPerShare);
  const qtyByCapital = Math.floor(totalCapital / entryPrice);
  const qty = Math.min(qtyByRisk, qtyByCapital);

  if (qty < 1) {
    return {
      valid: false,
      reason: `Calculated qty is 0 (risk/share ₹${riskPerShare.toFixed(2)}, entry ₹${entryPrice.toFixed(2)})`,
    };
  }

  const trailLevel =
    direction === 'LONG'
      ? roundTick(entryPrice + riskPerShare)
      : roundTick(entryPrice - riskPerShare);

  const targetPrice =
    direction === 'LONG'
      ? roundTick(entryPrice + riskPerShare * minRiskReward)
      : roundTick(entryPrice - riskPerShare * minRiskReward);

  // Check if nearest swing resistance/support blocks a 1:2 target
  if (direction === 'LONG') {
    const blockingResistance = indicators.recentSwingHighs
      .filter((h) => h > entryPrice && h < targetPrice)
      .sort((a, b) => a - b)[0];

    if (blockingResistance !== undefined) {
      return {
        valid: false,
        reason: `Swing resistance at ₹${blockingResistance.toFixed(2)} blocks 1:${minRiskReward} target ₹${targetPrice.toFixed(2)}`,
      };
    }
  } else {
    const blockingSupport = indicators.recentSwingLows
      .filter((l) => l < entryPrice && l > targetPrice)
      .sort((a, b) => b - a)[0];

    if (blockingSupport !== undefined) {
      return {
        valid: false,
        reason: `Swing support at ₹${blockingSupport.toFixed(2)} blocks 1:${minRiskReward} target ₹${targetPrice.toFixed(2)}`,
      };
    }
  }

  const riskAmount = roundTick(riskPerShare * qty);
  const rewardAmount = roundTick(riskPerShare * minRiskReward * qty);

  return {
    valid: true,
    stopLoss,
    trailLevel,
    targetPrice,
    qty,
    riskPerShare: roundTick(riskPerShare),
    riskAmount,
    rewardAmount,
  };
}

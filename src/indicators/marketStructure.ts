import type { Candle, KeyLevelsSnapshot, TradeDirection } from '../types/index.js';
import { getIstDateString, getIstMinutesOfDay } from '../utils/time.js';
import { calculateLatestEma } from './ema.js';

/**
 * Calculates Wilder's ADX(14) and ATR(14) from closed candles.
 * Returns null values when fewer than `period * 2` candles are available.
 */
export function calculateAdxAndAtr(
  candles: Candle[],
  period = 14,
): { adx14: number | null; atr14: number | null } {
  if (candles.length < period + 2) {
    return { adx14: null, atr14: null };
  }

  const trs: number[] = [];
  const plusDms: number[] = [];
  const minusDms: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const highDiff = cur.high - prev.high;
    const lowDiff = prev.low - cur.low;

    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close),
    );
    trs.push(tr);
    plusDms.push(highDiff > lowDiff && highDiff > 0 ? highDiff : 0);
    minusDms.push(lowDiff > highDiff && lowDiff > 0 ? lowDiff : 0);
  }

  if (trs.length < period) {
    return { adx14: null, atr14: null };
  }

  let smoothTr = trs.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothPlusDm = plusDms.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothMinusDm = minusDms.slice(0, period).reduce((a, b) => a + b, 0);

  const dxs: number[] = [];
  for (let i = period; i < trs.length; i++) {
    smoothTr = smoothTr - smoothTr / period + trs[i];
    smoothPlusDm = smoothPlusDm - smoothPlusDm / period + plusDms[i];
    smoothMinusDm = smoothMinusDm - smoothMinusDm / period + minusDms[i];

    const plusDi = smoothTr > 0 ? (100 * smoothPlusDm) / smoothTr : 0;
    const minusDi = smoothTr > 0 ? (100 * smoothMinusDm) / smoothTr : 0;
    const diSum = plusDi + minusDi;
    dxs.push(diSum > 0 ? (100 * Math.abs(plusDi - minusDi)) / diSum : 0);
  }

  const atr14 = Number((smoothTr / period).toFixed(2));
  if (dxs.length < period) {
    return { adx14: null, atr14 };
  }

  let adx = dxs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxs.length; i++) {
    adx = (adx * (period - 1) + dxs[i]) / period;
  }

  return {
    adx14: Number(adx.toFixed(2)),
    atr14,
  };
}

/**
 * Computes Previous Day High/Low (PDH/PDL) and today's 15m Opening Range (09:15–09:30 IST).
 */
export function calculateKeyLevels(
  candles: Candle[],
  referenceNowMs?: number,
): KeyLevelsSnapshot {
  if (candles.length === 0) {
    return { pdh: null, pdl: null, orbHigh: null, orbLow: null, adx14: null, atr14: null };
  }

  const latestTs = referenceNowMs ?? candles[candles.length - 1].timestamp;
  const todayIst = getIstDateString(latestTs);

  let prevDayDate: string | null = null;
  for (let i = candles.length - 1; i >= 0; i--) {
    const d = getIstDateString(candles[i].timestamp);
    if (d < todayIst) {
      prevDayDate = d;
      break;
    }
  }

  let pdh: number | null = null;
  let pdl: number | null = null;
  let orbHigh: number | null = null;
  let orbLow: number | null = null;

  for (const c of candles) {
    const d = getIstDateString(c.timestamp);
    if (prevDayDate && d === prevDayDate) {
      pdh = pdh === null ? c.high : Math.max(pdh, c.high);
      pdl = pdl === null ? c.low : Math.min(pdl, c.low);
    }
    if (d === todayIst) {
      const mins = getIstMinutesOfDay(c.timestamp);
      // 09:15 to 09:30 IST (first three 5m bars: 09:15, 09:20, 09:25)
      if (mins >= 9 * 60 + 15 && mins < 9 * 60 + 30) {
        orbHigh = orbHigh === null ? c.high : Math.max(orbHigh, c.high);
        orbLow = orbLow === null ? c.low : Math.min(orbLow, c.low);
      }
    }
  }

  const { adx14, atr14 } = calculateAdxAndAtr(candles, 14);

  return {
    pdh: pdh !== null ? Number(pdh.toFixed(2)) : null,
    pdl: pdl !== null ? Number(pdl.toFixed(2)) : null,
    orbHigh: orbHigh !== null ? Number(orbHigh.toFixed(2)) : null,
    orbLow: orbLow !== null ? Number(orbLow.toFixed(2)) : null,
    adx14,
    atr14,
  };
}

/**
 * Aggregates 5m candles into 15m candles and checks higher-timeframe trend alignment.
 */
export function evaluateHigherTimeframe15mTrend(
  candles5m: Candle[],
  direction: TradeDirection,
): { aligned: boolean; reason: string } {
  const bucketMs = 15 * 60_000;
  const buckets = new Map<number, Candle>();

  for (const c of candles5m) {
    const b = Math.floor(c.timestamp / bucketMs) * bucketMs;
    const ex = buckets.get(b);
    if (!ex) {
      buckets.set(b, { ...c, timestamp: b });
    } else {
      ex.high = Math.max(ex.high, c.high);
      ex.low = Math.min(ex.low, c.low);
      ex.close = c.close;
      ex.volume += c.volume;
    }
  }

  const candles15m = Array.from(buckets.values()).sort((a, b) => a.timestamp - b.timestamp);
  if (candles15m.length < 20) {
    return { aligned: true, reason: '15m warmup (<20 bars)' };
  }

  const closes = candles15m.map((c) => c.close);
  const latestClose = closes[closes.length - 1];
  const ema20 = calculateLatestEma(closes, 20);

  if (candles15m.length >= 50) {
    const ema50 = calculateLatestEma(closes, 50);
    const aligned =
      direction === 'LONG'
        ? latestClose > ema20 && ema20 >= ema50
        : latestClose < ema20 && ema20 <= ema50;
    return {
      aligned,
      reason: aligned ? '15m EMA20/50 aligned' : '15m EMA20/50 opposes signal',
    };
  }

  const aligned = direction === 'LONG' ? latestClose >= ema20 : latestClose <= ema20;
  return {
    aligned,
    reason: aligned ? '15m EMA20 aligned' : '15m price opposes EMA20',
  };
}

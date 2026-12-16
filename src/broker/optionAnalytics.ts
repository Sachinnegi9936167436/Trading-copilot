import type { OptionSuggestion, TradeDirection } from '../types/index.js';
import { getIstDateString, getIstMinutesOfDay } from '../utils/time.js';

export interface OptionChainItem {
  symbol?: string;
  strike_price?: number;
  option_type?: 'CE' | 'PE';
  ltp?: number;
  oi?: number;
  oich?: number;
  iv?: number;
}

export interface OptionChainMeta {
  expiryDate?: string;
  indiaVix?: number;
}

function isSameIstDate(expiryStr: string | undefined, nowMs: number): boolean {
  if (!expiryStr) return false;
  const todayIst = getIstDateString(nowMs); // YYYY-MM-DD
  if (expiryStr.includes(todayIst)) return true;
  // Handle DD-MM-YYYY format from FYERS expiryData
  const m = expiryStr.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (m) {
    return `${m[3]}-${m[2]}-${m[1]}` === todayIst;
  }
  return false;
}

/**
 * Analyzes FYERS option-chain strikes for PCR, OI walls, intraday OI change (oich),
 * IV crush risk, expiry-day 0-DTE ITM protection, and required lot capital.
 */
export function analyzeOptionChain(
  chain: OptionChainItem[],
  spotPrice: number,
  direction: TradeDirection,
  fallback: OptionSuggestion,
  nowMs: number = Date.now(),
  meta?: OptionChainMeta,
): OptionSuggestion {
  if (!Array.isArray(chain) || chain.length === 0) {
    return fallback;
  }

  let totalCallOi = 0;
  let totalPutOi = 0;
  let totalCallOich = 0;
  let totalPutOich = 0;
  let callWallStrike: number | undefined;
  let maxCallOi = -1;
  let putWallStrike: number | undefined;
  let maxPutOi = -1;

  for (const item of chain) {
    const oi = typeof item.oi === 'number' ? item.oi : 0;
    const oich = typeof item.oich === 'number' ? item.oich : 0;
    const strike = typeof item.strike_price === 'number' ? item.strike_price : undefined;
    if (item.option_type === 'CE') {
      totalCallOi += oi;
      totalCallOich += oich;
      if (strike !== undefined && oi > maxCallOi) {
        maxCallOi = oi;
        callWallStrike = strike;
      }
    } else if (item.option_type === 'PE') {
      totalPutOi += oi;
      totalPutOich += oich;
      if (strike !== undefined && oi > maxPutOi) {
        maxPutOi = oi;
        putWallStrike = strike;
      }
    }
  }

  const pcr = totalCallOi > 0 ? Number((totalPutOi / totalCallOi).toFixed(2)) : undefined;
  const oichBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    totalPutOich > Math.max(0, totalCallOich) * 1.25 && totalPutOich > 0
      ? 'BULLISH'
      : totalCallOich > Math.max(0, totalPutOich) * 1.25 && totalCallOich > 0
        ? 'BEARISH'
        : 'NEUTRAL';

  const targetType = fallback.optionType;
  const matches = chain.filter(
    (item) => item.option_type === targetType && typeof item.strike_price === 'number',
  );
  if (matches.length === 0) return fallback;

  // Sort by distance from spot to identify ATM
  const byAtm = [...matches].sort(
    (a, b) => Math.abs((a.strike_price ?? 0) - spotPrice) - Math.abs((b.strike_price ?? 0) - spotPrice),
  );
  const atm = byAtm[0];

  const isExpiryDay = isSameIstDate(meta?.expiryDate, nowMs);
  const istMins = getIstMinutesOfDay(nowMs);
  // Force 1-step ITM on expiry day (0-DTE) or after 13:00 IST to avoid theta crush
  const preferItm = isExpiryDay || istMins >= 13 * 60;
  const itmMatches = matches
    .filter((item) =>
      targetType === 'CE'
        ? (item.strike_price ?? 0) < (atm.strike_price ?? spotPrice)
        : (item.strike_price ?? 0) > (atm.strike_price ?? spotPrice),
    )
    .sort((a, b) =>
      targetType === 'CE'
        ? (b.strike_price ?? 0) - (a.strike_price ?? 0)
        : (a.strike_price ?? 0) - (b.strike_price ?? 0),
    );

  const selected = preferItm && itmMatches.length > 0 ? itmMatches[0] : atm;
  const selectedMode: 'ATM' | 'ITM' = selected === atm ? 'ATM' : 'ITM';
  const premiumLtp = typeof selected.ltp === 'number' ? selected.ltp : undefined;
  const iv = typeof selected.iv === 'number' ? Number(selected.iv.toFixed(1)) : undefined;
  const requiredCapital =
    premiumLtp !== undefined ? Number((premiumLtp * fallback.lotSize).toFixed(2)) : undefined;

  const warnings: string[] = [];
  if (direction === 'LONG') {
    if (
      callWallStrike !== undefined &&
      callWallStrike > spotPrice &&
      (callWallStrike - spotPrice) / spotPrice < 0.0025
    ) {
      warnings.push(`Near Call OI Wall (${callWallStrike})`);
    } else if (pcr !== undefined && pcr < 0.75) {
      warnings.push(`Bearish PCR (${pcr})`);
    }
    if (oichBias === 'BEARISH') {
      warnings.push('Fresh Call writing (bearish OICH)');
    }
  } else {
    if (
      putWallStrike !== undefined &&
      putWallStrike < spotPrice &&
      (spotPrice - putWallStrike) / spotPrice < 0.0025
    ) {
      warnings.push(`Near Put OI Wall (${putWallStrike})`);
    } else if (pcr !== undefined && pcr > 1.35) {
      warnings.push(`Bullish PCR (${pcr})`);
    }
    if (oichBias === 'BULLISH') {
      warnings.push('Fresh Put writing (bullish OICH)');
    }
  }

  if (iv !== undefined && iv > 30) {
    warnings.push(`High IV (${iv}%)`);
  } else if (meta?.indiaVix !== undefined && meta.indiaVix > 20) {
    warnings.push(`Elevated VIX (${meta.indiaVix.toFixed(1)})`);
  }

  if (isExpiryDay && istMins >= 14 * 60) {
    warnings.push('0-DTE late expiry theta risk');
  }

  return {
    contractSymbol: selected.symbol ?? fallback.contractSymbol,
    strike: selected.strike_price ?? fallback.strike,
    optionType: targetType,
    premiumLtp,
    lotSize: fallback.lotSize,
    itmAlternative: fallback.itmAlternative,
    selectedMode,
    pcr,
    callWallStrike,
    putWallStrike,
    requiredCapital,
    oiBiasWarning: warnings.length > 0 ? warnings.join(' | ') : undefined,
    oichBias,
    iv,
    isExpiryDay,
  };
}

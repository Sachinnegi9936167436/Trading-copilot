import type { OptionSuggestion, ResolvedSymbol, TradeDirection } from '../types/index.js';

const INDEX_MAP: Record<string, string> = {
  NIFTY: 'NSE:NIFTY50-INDEX',
  NIFTY50: 'NSE:NIFTY50-INDEX',
  BANKNIFTY: 'NSE:NIFTYBANK-INDEX',
  NIFTYBANK: 'NSE:NIFTYBANK-INDEX',
  FINNIFTY: 'NSE:FINNIFTY-INDEX',
  MIDCPNIFTY: 'NSE:MIDCPNIFTY-INDEX',
  SENSEX: 'BSE:SENSEX-INDEX',
};

const INDEX_SPEC: Record<string, { step: number; lotSize: number; root: string }> = {
  NIFTY: { step: 50, lotSize: 75, root: 'NIFTY' },
  NIFTY50: { step: 50, lotSize: 75, root: 'NIFTY' },
  BANKNIFTY: { step: 100, lotSize: 30, root: 'BANKNIFTY' },
  NIFTYBANK: { step: 100, lotSize: 30, root: 'BANKNIFTY' },
  FINNIFTY: { step: 50, lotSize: 65, root: 'FINNIFTY' },
  MIDCPNIFTY: { step: 25, lotSize: 120, root: 'MIDCPNIFTY' },
  SENSEX: { step: 100, lotSize: 20, root: 'SENSEX' },
};

export function suggestOptionStrike(
  rawIndex: string,
  spotPrice: number,
  direction: TradeDirection,
): OptionSuggestion {
  const key = rawIndex.trim().toUpperCase();
  const spec = INDEX_SPEC[key] ?? { step: 50, lotSize: 75, root: key };
  const atmStrike = Math.round(spotPrice / spec.step) * spec.step;
  const optionType: 'CE' | 'PE' = direction === 'LONG' ? 'CE' : 'PE';
  const itmStrike = direction === 'LONG' ? atmStrike - spec.step : atmStrike + spec.step;

  return {
    contractSymbol: `${spec.root} ${atmStrike} ${optionType}`,
    strike: atmStrike,
    optionType,
    lotSize: spec.lotSize,
    itmAlternative: `${spec.root} ${itmStrike} ${optionType}`,
  };
}

const MONTH_CODES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/**
 * Formats an option symbol into FYERS monthly format e.g. NSE:NIFTY26DEC25900CE
 * when user passes "NIFTY 25900 CE" (or explicit expiry "NIFTY 26DEC 25900 CE").
 */
function buildOptionSymbol(
  underlying: string,
  strike: string,
  optionType: 'CE' | 'PE',
  explicitExpiry?: string,
  referenceDate: Date = new Date(),
): string {
  const exchange = underlying === 'SENSEX' ? 'BSE' : 'NSE';
  if (explicitExpiry) {
    return `${exchange}:${underlying}${explicitExpiry.toUpperCase()}${strike}${optionType}`;
  }
  const yy = String(referenceDate.getFullYear()).slice(-2);
  const mmm = MONTH_CODES[referenceDate.getMonth()];
  return `${exchange}:${underlying}${yy}${mmm}${strike}${optionType}`;
}

/**
 * Maps user-friendly NSE symbol inputs into FYERS API v3 symbols.
 * Examples:
 * - "SBIN" -> NSE:SBIN-EQ
 * - "NIFTY" -> NSE:NIFTY50-INDEX
 * - "NIFTY 25900 CE" -> NSE:NIFTY26DEC25900CE + underlying NSE:NIFTY50-INDEX
 * - "NSE:RELIANCE-EQ" -> NSE:RELIANCE-EQ
 */
export function resolveSymbol(
  rawInput: string,
  referenceDate: Date = new Date(),
  market: 'NSE' | 'US' = 'NSE',
): ResolvedSymbol {
  const cleaned = rawInput.trim().toUpperCase().replace(/\s+/g, ' ');
  if (!cleaned) {
    throw new Error('Symbol cannot be empty');
  }

  if (market === 'US') {
    const ticker = cleaned.split(' ')[0];
    return {
      rawInput: ticker,
      fyersSymbol: ticker,
      isOption: false,
      subscriptions: [ticker],
    };
  }

  // Already a full FYERS symbol
  if (cleaned.includes(':')) {
    const isOpt = /(CE|PE)$/.test(cleaned) && !cleaned.endsWith('-EQ') && !cleaned.endsWith('-INDEX');
    let underlyingSymbol: string | undefined;
    if (isOpt) {
      if (cleaned.includes('SENSEX')) underlyingSymbol = INDEX_MAP.SENSEX;
      else if (cleaned.includes('BANKNIFTY')) underlyingSymbol = INDEX_MAP.BANKNIFTY;
      else if (cleaned.includes('FINNIFTY')) underlyingSymbol = INDEX_MAP.FINNIFTY;
      else if (cleaned.includes('NIFTY')) underlyingSymbol = INDEX_MAP.NIFTY;
    }
    return {
      rawInput: cleaned,
      fyersSymbol: cleaned,
      underlyingSymbol,
      isOption: isOpt,
      subscriptions: underlyingSymbol ? [cleaned, underlyingSymbol] : [cleaned],
    };
  }

  // Option format: "NIFTY 25900 CE" or "BANKNIFTY 52000 PE" or "NIFTY 26DEC 25900 CE"
  const optMatch = cleaned.match(/^([A-Z]+)\s+(?:(\d{2}[A-Z]{3}|\d{5})\s+)?(\d+(?:\.\d+)?)\s+(CE|PE)$/);
  if (optMatch) {
    const [, root, expiry, strike, optType] = optMatch;
    const fyersSymbol = buildOptionSymbol(root, strike, optType as 'CE' | 'PE', expiry, referenceDate);
    const underlyingSymbol = INDEX_MAP[root] ?? `NSE:${root}-EQ`;
    return {
      rawInput: cleaned,
      fyersSymbol,
      underlyingSymbol,
      isOption: true,
      subscriptions: [fyersSymbol, underlyingSymbol],
    };
  }

  // Index spot
  if (INDEX_MAP[cleaned]) {
    const fyersSymbol = INDEX_MAP[cleaned];
    return {
      rawInput: cleaned,
      fyersSymbol,
      isOption: false,
      isIndexSpot: true,
      subscriptions: [fyersSymbol],
    };
  }

  // Default cash equity on NSE
  const fyersSymbol = `NSE:${cleaned}-EQ`;
  return {
    rawInput: cleaned,
    fyersSymbol,
    isOption: false,
    subscriptions: [fyersSymbol],
  };
}

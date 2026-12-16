export type TradingMode = 'PAPER' | 'LIVE_ASSIST';

export type EngineState = 'IDLE' | 'WATCHING' | 'IN_TRADE' | 'LOCKED_OUT';

export type TradeDirection = 'LONG' | 'SHORT';

export function formatDirectionLabel(direction: TradeDirection): 'CALL' | 'PUT' {
  return direction === 'LONG' ? 'CALL' : 'PUT';
}

export type NewsSeverity = 'CLEAR' | 'CAUTION' | 'BLOCK';

export interface Candle {
  /** Epoch milliseconds at candle open */
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Tick {
  symbol: string;
  ltp: number;
  timestamp: number;
  volume?: number;
}

export interface ResolvedSymbol {
  /** Raw user input e.g. "SBIN" or "NIFTY 25900 CE" */
  rawInput: string;
  /** Primary FYERS symbol to trade/watch e.g. "NSE:SBIN-EQ" */
  fyersSymbol: string;
  /** Optional underlying spot index e.g. "NSE:NIFTY50-INDEX" when an option is watched */
  underlyingSymbol?: string;
  /** Whether this is an option contract */
  isOption: boolean;
  /** Whether this is a spot index (e.g. NIFTY, BANKNIFTY, SENSEX) */
  isIndexSpot?: boolean;
  /** Subscriptions required during WATCHING (1 for equity/index, 2 for option+spot) */
  subscriptions: string[];
}

export interface IndicatorSnapshot {
  vwap: number;
  ema20: number;
  ema50: number;
  rsi14: number;
  volumeRatio: number;
  avgVolume20: number;
  swingHigh5: number | null;
  swingLow5: number | null;
  recentSwingHighs: number[];
  recentSwingLows: number[];
}

export interface FeeBreakdown {
  buyValue: number;
  sellValue: number;
  turnover: number;
  brokerage: number;
  stt: number;
  nseTxnCharge: number;
  stampDuty: number;
  sebiFee: number;
  gst: number;
  totalCharges: number;
}

export interface OptionSuggestion {
  contractSymbol: string;
  strike: number;
  optionType: 'CE' | 'PE';
  premiumLtp?: number;
  lotSize: number;
  itmAlternative: string;
  selectedMode?: 'ATM' | 'ITM';
  pcr?: number;
  callWallStrike?: number;
  putWallStrike?: number;
  requiredCapital?: number;
  estimatedOptionSl?: number;
  estimatedOptionTarget?: number;
  oiBiasWarning?: string;
  oichBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  iv?: number;
  isExpiryDay?: boolean;
}

export interface KeyLevelsSnapshot {
  pdh: number | null;
  pdl: number | null;
  orbHigh: number | null;
  orbLow: number | null;
  adx14: number | null;
  atr14: number | null;
}

export interface ConfluenceReport {
  score: number;
  grade: 'A+' | 'A' | 'B' | 'C';
  patterns: string[];
  reasons: string[];
}

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface TradeSetup {
  id: string;
  symbol: string;
  rawSymbol: string;
  direction: TradeDirection;
  entryPrice: number;
  stopLoss: number;
  trailLevel: number;
  targetPrice: number;
  qty: number;
  riskAmount: number;
  rewardAmount: number;
  estimatedCharges: FeeBreakdown;
  createdAt: number;
  indicators: IndicatorSnapshot;
  confluence?: ConfluenceReport;
  optionSuggestion?: OptionSuggestion;
  riskLevel?: RiskLevel;
  riskReasons?: string[];
}

export interface OpenTrade {
  id: string;
  symbol: string;
  rawSymbol: string;
  direction: TradeDirection;
  entryPrice: number;
  initialStopLoss: number;
  currentStopLoss: number;
  trailLevel: number;
  targetPrice: number;
  qty: number;
  breakevenMoved: boolean;
  enteredAt: number;
  mode: TradingMode;
  alertsSent: string[];
}

export interface CompletedTrade {
  id: string;
  tradingDateIst: string;
  symbol: string;
  rawSymbol: string;
  direction: TradeDirection;
  entryPrice: number;
  exitPrice: number;
  qty: number;
  grossPnl: number;
  charges: FeeBreakdown;
  netPnl: number;
  exitReason: string;
  mode: TradingMode;
  enteredAt: number;
  exitedAt: number;
}

export interface DailySummary {
  tradingDateIst: string;
  tradesCount: number;
  grossPnl: number;
  totalCharges: number;
  netPnl: number;
  isLockedOut: boolean;
  trades: CompletedTrade[];
}

export interface NewsStatus {
  severity: NewsSeverity;
  reason: string;
  source: 'MACRO_CALENDAR' | 'RSS_FEED' | 'PRICE_SHOCK' | 'NONE';
  blockedUntil?: number;
}

export interface PersistedEngineSnapshot {
  state: EngineState;
  tradingDateIst: string;
  watchedSymbol: ResolvedSymbol | null;
  pendingSetup: TradeSetup | null;
  openTrade: OpenTrade | null;
  lockoutReason: string | null;
  updatedAt: number;
}

import type { Candle, OptionSuggestion, Tick, TradeDirection } from '../types/index.js';

export interface MarketDataHandlers {
  onTick: (tick: Tick) => void | Promise<void>;
  onCandle1mClosed?: (symbol: string, candle: Candle) => void | Promise<void>;
  onCandle5mClosed?: (symbol: string, candle: Candle) => void | Promise<void>;
  onAuthError?: (code: number, message: string) => void | Promise<void>;
  onError?: (error: Error) => void | Promise<void>;
}

export interface MarketDataProvider {
  readonly name: string;
  getHistorical5mCandles(symbol: string, count?: number): Promise<Candle[]>;
  getHistoricalCandles?(symbol: string, timeframeMinutes: number, count?: number): Promise<Candle[]>;
  subscribe(symbols: string[], handlers: MarketDataHandlers): Promise<void>;
  unsubscribeAll(): Promise<void>;
  disconnect(): Promise<void>;
  getOptionChainSuggestion?(
    spotSymbol: string,
    rawIndex: string,
    spotPrice: number,
    direction: TradeDirection,
  ): Promise<OptionSuggestion | null>;
}

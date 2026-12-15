import type {
  CompletedTrade,
  DailySummary,
  PersistedEngineSnapshot,
} from '../types/index.js';

export interface CopilotStore {
  saveEngineSnapshot(snapshot: PersistedEngineSnapshot): Promise<void>;
  loadEngineSnapshot(): Promise<PersistedEngineSnapshot | null>;
  insertCompletedTrade(trade: CompletedTrade): Promise<void>;
  getTradesByDate(tradingDateIst?: string): Promise<CompletedTrade[]>;
  getDailySummary(tradingDateIst?: string, isLockedOut?: boolean): Promise<DailySummary>;
  hasSeenNews(guid: string): Promise<boolean>;
  markNewsSeen(
    guid: string,
    source: string,
    title: string,
    severity: string,
    seenAt: number,
  ): Promise<void>;
  saveFyersToken(token: string, updatedAt: number): Promise<void>;
  loadFyersToken(): Promise<{ token: string; updatedAt: number } | null>;
  close(): Promise<void>;
}

/**
 * Aggregates completed trades into a DailySummary with rounded P&L and charges.
 */
export function buildDailySummary(
  tradingDateIst: string,
  trades: CompletedTrade[],
  isLockedOut = false,
): DailySummary {
  let grossPnl = 0;
  let totalCharges = 0;
  let netPnl = 0;

  for (const t of trades) {
    grossPnl += t.grossPnl;
    totalCharges += t.charges.totalCharges;
    netPnl += t.netPnl;
  }

  return {
    tradingDateIst,
    tradesCount: trades.length,
    grossPnl: Number(grossPnl.toFixed(2)),
    totalCharges: Number(totalCharges.toFixed(2)),
    netPnl: Number(netPnl.toFixed(2)),
    isLockedOut,
    trades,
  };
}

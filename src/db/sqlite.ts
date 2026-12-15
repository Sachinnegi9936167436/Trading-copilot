import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CompletedTrade,
  DailySummary,
  PersistedEngineSnapshot,
} from '../types/index.js';
import { getIstDateString } from '../utils/time.js';
import { buildDailySummary, type CopilotStore } from './types.js';

export class CopilotDatabase implements CopilotStore {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      const dir = path.dirname(dbPath);
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS engine_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        state TEXT NOT NULL,
        trading_date_ist TEXT NOT NULL,
        watched_symbol_json TEXT,
        pending_setup_json TEXT,
        open_trade_json TEXT,
        lockout_reason TEXT,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS trades (
        id TEXT PRIMARY KEY,
        trading_date_ist TEXT NOT NULL,
        symbol TEXT NOT NULL,
        raw_symbol TEXT NOT NULL,
        direction TEXT NOT NULL,
        entry_price REAL NOT NULL,
        exit_price REAL NOT NULL,
        qty INTEGER NOT NULL,
        gross_pnl REAL NOT NULL,
        total_charges REAL NOT NULL,
        charges_json TEXT NOT NULL,
        net_pnl REAL NOT NULL,
        exit_reason TEXT NOT NULL,
        mode TEXT NOT NULL,
        entered_at INTEGER NOT NULL,
        exited_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_trades_date ON trades(trading_date_ist);

      CREATE TABLE IF NOT EXISTS news_seen (
        guid TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        title TEXT NOT NULL,
        severity TEXT NOT NULL,
        seen_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  async saveEngineSnapshot(snapshot: PersistedEngineSnapshot): Promise<void> {
    const stmt = this.db.prepare(`
      INSERT INTO engine_state (
        id, state, trading_date_ist, watched_symbol_json,
        pending_setup_json, open_trade_json, lockout_reason, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        state = excluded.state,
        trading_date_ist = excluded.trading_date_ist,
        watched_symbol_json = excluded.watched_symbol_json,
        pending_setup_json = excluded.pending_setup_json,
        open_trade_json = excluded.open_trade_json,
        lockout_reason = excluded.lockout_reason,
        updated_at = excluded.updated_at
    `);

    stmt.run(
      snapshot.state,
      snapshot.tradingDateIst,
      snapshot.watchedSymbol ? JSON.stringify(snapshot.watchedSymbol) : null,
      snapshot.pendingSetup ? JSON.stringify(snapshot.pendingSetup) : null,
      snapshot.openTrade ? JSON.stringify(snapshot.openTrade) : null,
      snapshot.lockoutReason,
      snapshot.updatedAt,
    );
  }

  async loadEngineSnapshot(): Promise<PersistedEngineSnapshot | null> {
    const row = this.db
      .prepare(
        `SELECT state, trading_date_ist, watched_symbol_json, pending_setup_json,
                open_trade_json, lockout_reason, updated_at
         FROM engine_state WHERE id = 1`,
      )
      .get() as
      | {
          state: PersistedEngineSnapshot['state'];
          trading_date_ist: string;
          watched_symbol_json: string | null;
          pending_setup_json: string | null;
          open_trade_json: string | null;
          lockout_reason: string | null;
          updated_at: number;
        }
      | undefined;

    if (!row) return null;

    return {
      state: row.state,
      tradingDateIst: row.trading_date_ist,
      watchedSymbol: row.watched_symbol_json ? JSON.parse(row.watched_symbol_json) : null,
      pendingSetup: row.pending_setup_json ? JSON.parse(row.pending_setup_json) : null,
      openTrade: row.open_trade_json ? JSON.parse(row.open_trade_json) : null,
      lockoutReason: row.lockout_reason,
      updatedAt: row.updated_at,
    };
  }

  async insertCompletedTrade(trade: CompletedTrade): Promise<void> {
    const stmt = this.db.prepare(`
      INSERT INTO trades (
        id, trading_date_ist, symbol, raw_symbol, direction,
        entry_price, exit_price, qty, gross_pnl, total_charges,
        charges_json, net_pnl, exit_reason, mode, entered_at, exited_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      trade.id,
      trade.tradingDateIst,
      trade.symbol,
      trade.rawSymbol,
      trade.direction,
      trade.entryPrice,
      trade.exitPrice,
      trade.qty,
      trade.grossPnl,
      trade.charges.totalCharges,
      JSON.stringify(trade.charges),
      trade.netPnl,
      trade.exitReason,
      trade.mode,
      trade.enteredAt,
      trade.exitedAt,
    );
  }

  async getTradesByDate(tradingDateIst: string = getIstDateString()): Promise<CompletedTrade[]> {
    const rows = this.db
      .prepare(
        `SELECT id, trading_date_ist, symbol, raw_symbol, direction,
                entry_price, exit_price, qty, gross_pnl, charges_json,
                net_pnl, exit_reason, mode, entered_at, exited_at
         FROM trades
         WHERE trading_date_ist = ?
         ORDER BY exited_at ASC`,
      )
      .all(tradingDateIst) as Array<{
      id: string;
      trading_date_ist: string;
      symbol: string;
      raw_symbol: string;
      direction: CompletedTrade['direction'];
      entry_price: number;
      exit_price: number;
      qty: number;
      gross_pnl: number;
      charges_json: string;
      net_pnl: number;
      exit_reason: string;
      mode: CompletedTrade['mode'];
      entered_at: number;
      exited_at: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      tradingDateIst: r.trading_date_ist,
      symbol: r.symbol,
      rawSymbol: r.raw_symbol,
      direction: r.direction,
      entryPrice: r.entry_price,
      exitPrice: r.exit_price,
      qty: r.qty,
      grossPnl: r.gross_pnl,
      charges: JSON.parse(r.charges_json),
      netPnl: r.net_pnl,
      exitReason: r.exit_reason,
      mode: r.mode,
      enteredAt: r.entered_at,
      exitedAt: r.exited_at,
    }));
  }

  async getDailySummary(
    tradingDateIst: string = getIstDateString(),
    isLockedOut = false,
  ): Promise<DailySummary> {
    const trades = await this.getTradesByDate(tradingDateIst);
    return buildDailySummary(tradingDateIst, trades, isLockedOut);
  }

  async hasSeenNews(guid: string): Promise<boolean> {
    const row = this.db.prepare('SELECT 1 FROM news_seen WHERE guid = ?').get(guid);
    return Boolean(row);
  }

  async markNewsSeen(
    guid: string,
    source: string,
    title: string,
    severity: string,
    seenAt: number,
  ): Promise<void> {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO news_seen (guid, source, title, severity, seen_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(guid, source, title, severity, seenAt);
  }

  async saveFyersToken(token: string, updatedAt: number): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES ('fyers_access_token', ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`,
      )
      .run(token, updatedAt);
  }

  async loadFyersToken(): Promise<{ token: string; updatedAt: number } | null> {
    const row = this.db
      .prepare(`SELECT value, updated_at FROM app_settings WHERE key = 'fyers_access_token'`)
      .get() as { value: string; updated_at: number } | undefined;
    return row ? { token: row.value, updatedAt: row.updated_at } : null;
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

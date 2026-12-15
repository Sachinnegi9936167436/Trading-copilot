import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/config/env.js';
import { CopilotDatabase } from '../src/db/sqlite.js';
import { MockReplayProvider } from '../src/broker/mockReplayProvider.js';
import { NewsShield } from '../src/news/newsShield.js';
import { TradingStateMachine, type Notifier } from '../src/engine/stateMachine.js';
import type { TradeSetup } from '../src/types/index.js';

class SpyNotifier implements Notifier {
  messages: string[] = [];
  setups: TradeSetup[] = [];

  async sendMessage(text: string): Promise<void> {
    this.messages.push(text);
  }

  async sendSetupCard(setup: TradeSetup): Promise<void> {
    this.setups.push(setup);
  }
}

describe('Four-State Single-Focus Engine', () => {
  it('transitions IDLE -> WATCHING -> IN_TRADE -> IDLE with 1:1 breakeven trail & 1:2 target', async () => {
    const config = loadConfig({ TRADING_MODE: 'PAPER', SQLITE_DB_PATH: ':memory:' });
    const db = new CopilotDatabase(':memory:');
    const broker = new MockReplayProvider('trending_win', 0);
    const newsShield = new NewsShield(db);
    const notifier = new SpyNotifier();
    let now = Date.parse('2026-12-14T13:50:00+05:30');

    const machine = new TradingStateMachine(config, db, broker, newsShield, notifier, () => now);
    expect(machine.getState()).toBe('IDLE');

    const watchRes = await machine.watch('SBIN');
    expect(watchRes.ok).toBe(true);
    expect(machine.getState()).toBe('WATCHING');

    // Trigger 5m breakout candle
    await broker.runScenario('NSE:SBIN-EQ');
    // Since runScenario emits ticks immediately, let's test explicit step-by-step control:
    // Verify setup was generated
    expect(notifier.setups.length).toBe(1);
    const setup = notifier.setups[0];

    // Enter trade -> IN_TRADE
    const enterRes = await machine.enterTrade(setup.entryPrice);
    expect(enterRes.ok).toBe(true);
    expect(machine.getState()).toBe('IN_TRADE');

    // Tick reaches 1:1 trail level
    await machine.handleTick({ symbol: setup.symbol, ltp: setup.trailLevel + 0.1, timestamp: now + 60_000 });
    expect(notifier.messages.some((m) => m.includes('MOVE BROKER SL TO BREAKEVEN'))).toBe(true);
    expect(machine.getSnapshot().openTrade?.currentStopLoss).toBeGreaterThanOrEqual(setup.entryPrice);

    // Tick reaches 1:2 target -> PAPER auto-exits -> IDLE
    await machine.handleTick({ symbol: setup.symbol, ltp: setup.targetPrice + 0.1, timestamp: now + 120_000 });
    expect(notifier.messages.some((m) => m.includes('BOOK PROFIT — 1:2 Target reached'))).toBe(true);
    expect(machine.getState()).toBe('IDLE');
    expect(machine.getDailySummary().tradesCount).toBe(1);
    expect(machine.getDailySummary().netPnl).toBeGreaterThan(0);

    db.close();
  });

  it('triggers 15:10 IST cutoff alert and LOCKED_OUT after 2 trades or ₹100 loss', async () => {
    const config = loadConfig({
      TRADING_MODE: 'PAPER',
      MAX_TRADES_PER_DAY: '2',
      MAX_DAILY_LOSS: '100',
      SQLITE_DB_PATH: ':memory:',
    });
    const db = new CopilotDatabase(':memory:');
    const broker = new MockReplayProvider('trending_win', 0);
    const newsShield = new NewsShield(db);
    const notifier = new SpyNotifier();
    let now = Date.parse('2026-12-14T14:00:00+05:30');

    const machine = new TradingStateMachine(config, db, broker, newsShield, notifier, () => now);

    // Trade 1
    await machine.watch('SBIN');
    await machine.handle5mCandleClosed('NSE:SBIN-EQ', {
      timestamp: now,
      open: 799.5,
      high: 801.0,
      low: 799.1,
      close: 800.6,
      volume: 28_000,
    });
    const setup1 = notifier.setups[0];
    await machine.enterTrade(setup1.entryPrice);

    // Advance time to 15:10 IST -> cutoff alert
    now = Date.parse('2026-12-14T15:10:00+05:30');
    await machine.checkIntradayCutoff(now);
    expect(notifier.messages.some((m) => m.includes('15:10 IST intraday cutoff'))).toBe(true);

    await machine.exitTrade(setup1.targetPrice, 'CUTOFF_EXIT');
    expect(machine.getState()).toBe('IDLE');

    // Trade 2 -> should transition to LOCKED_OUT (before 14:45 IST cutoff)
    now = Date.parse('2026-12-14T14:30:00+05:30');
    await machine.watch('SBIN');
    await machine.handle5mCandleClosed('NSE:SBIN-EQ', {
      timestamp: now,
      open: 799.5,
      high: 801.0,
      low: 799.1,
      close: 800.6,
      volume: 28_000,
    });
    const setup2 = notifier.setups[1];
    await machine.enterTrade(setup2.entryPrice);
    await machine.exitTrade(setup2.targetPrice, 'TARGET_1_2_HIT');

    expect(machine.getState()).toBe('LOCKED_OUT');
    const blockedWatch = await machine.watch('SBIN');
    expect(blockedWatch.ok).toBe(false);
    expect(blockedWatch.message).toContain('LOCKED_OUT');

    // Next trading day rolls over to IDLE
    now = Date.parse('2026-12-15T09:15:00+05:30');
    expect(machine.getState()).toBe('IDLE');

    db.close();
  });

  it('persists state in SQLite across restarts', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const os = await import('node:os');
    const dbFile = path.join(os.tmpdir(), `copilot-test-${Date.now()}.db`);

    const config = loadConfig({ TRADING_MODE: 'PAPER', SQLITE_DB_PATH: dbFile });
    const db1 = new CopilotDatabase(dbFile);
    const broker1 = new MockReplayProvider('trending_win', 0);
    const notifier1 = new SpyNotifier();
    const now = Date.parse('2026-12-14T11:00:00+05:30');

    const m1 = new TradingStateMachine(config, db1, broker1, new NewsShield(db1), notifier1, () => now);
    await m1.init();
    await m1.watch('SBIN');
    expect(m1.getState()).toBe('WATCHING');
    await db1.close();

    // Reopen DB in a fresh StateMachine instance
    const db2 = new CopilotDatabase(dbFile);
    const broker2 = new MockReplayProvider('trending_win', 0);
    const notifier2 = new SpyNotifier();
    const m2 = new TradingStateMachine(config, db2, broker2, new NewsShield(db2), notifier2, () => now);
    await m2.init();
    expect(m2.getState()).toBe('WATCHING');
    expect(m2.getSnapshot().watchedSymbol?.fyersSymbol).toBe('NSE:SBIN-EQ');
    await db2.close();

    try {
      fs.unlinkSync(dbFile);
    } catch {
      // ignore cleanup
    }
  });
});

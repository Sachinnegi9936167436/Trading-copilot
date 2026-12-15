import { loadConfig } from '../config/env.js';
import { CopilotDatabase } from '../db/sqlite.js';
import { MockReplayProvider, type ReplayScenario } from '../broker/mockReplayProvider.js';
import { NewsShield } from '../news/newsShield.js';
import { TradingStateMachine, type Notifier } from '../engine/stateMachine.js';
import { formatSetupCardText } from '../telegram/bot.js';
import type { TradeSetup } from '../types/index.js';

class ConsoleTelegramNotifier implements Notifier {
  public lastSetup: TradeSetup | null = null;

  async sendMessage(text: string): Promise<void> {
    console.log(`[TELEGRAM -> USER]\n${text}\n`);
  }

  async sendSetupCard(setup: TradeSetup): Promise<void> {
    this.lastSetup = setup;
    console.log(`[TELEGRAM SETUP CARD -> USER]\n${formatSetupCardText(setup)}`);
    console.log(`[INLINE BUTTONS]: [✅ I Entered]  [❌ Skip]\n`);
  }
}

async function runReplay(scenario: ReplayScenario = 'trending_win'): Promise<void> {
  console.log(`\n========================================`);
  console.log(`REPLAY SCENARIO: ${scenario} (PAPER mode)`);
  console.log(`========================================\n`);

  const config = loadConfig({
    TRADING_MODE: 'PAPER',
    TOTAL_CAPITAL: '10000',
    MAX_RISK_PER_TRADE: '50',
    MAX_DAILY_LOSS: '100',
    MAX_TRADES_PER_DAY: '2',
    MIN_RISK_REWARD: '2',
    SQLITE_DB_PATH: ':memory:',
  });

  const db = new CopilotDatabase(':memory:');
  const broker = new MockReplayProvider(scenario, 10);
  const newsShield = new NewsShield(db);
  const notifier = new ConsoleTelegramNotifier();

  let currentTime = Date.parse('2026-12-14T13:50:00+05:30');
  const machine = new TradingStateMachine(config, db, broker, newsShield, notifier, () => currentTime);
  await machine.init();

  console.log(`Initial State: ${machine.getState()}`);

  // 1. User sends /watch SBIN -> IDLE -> WATCHING
  const watchRes = await machine.watch('SBIN');
  console.log(`[USER -> /watch SBIN]\n${watchRes.message}`);
  console.log(`State after /watch: ${machine.getState()}\n`);

  // 2. Run scenario in background while we simulate user tapping [✅ I Entered] once setup card arrives
  const scenarioPromise = (async () => {
    // Emit warmup 1m + breakout 5m candle, then wait briefly before ticks if we want user to enter
    await broker.runScenario('NSE:SBIN-EQ');
  })();

  // Wait briefly for breakout 5m candle to produce pendingSetup, then simulate user tapping [✅ I Entered]
  await new Promise((r) => setTimeout(r, 5));
  if (notifier.lastSetup) {
    currentTime += 5_000;
    const enterRes = await machine.enterTrade(notifier.lastSetup.entryPrice);
    console.log(`[USER -> Taps ✅ I Entered (/entered ${notifier.lastSetup.entryPrice})]\nState: ${machine.getState()}\n`);
    void enterRes;
  }

  await scenarioPromise;

  if (scenario === 'news_shock_exit' && machine.getState() === 'IN_TRADE') {
    const exitRes = await machine.exitTrade(799.5, 'MANUAL_NEWS_SHOCK_EXIT');
    console.log(`[USER -> /exited 799.5]\n${exitRes.message}\n`);
  }

  const summary = machine.getDailySummary();
  console.log(`[USER -> /today]`);
  console.log(
    `Date: ${summary.tradingDateIst} | Trades: ${summary.tradesCount} | Gross P&L: ₹${summary.grossPnl.toFixed(2)} | FYERS Charges: ₹${summary.totalCharges.toFixed(2)} | Net P&L: ₹${summary.netPnl.toFixed(2)}`,
  );
  console.log(`Final State: ${machine.getState()}\n`);

  await broker.disconnect();
  await db.close();
}

const arg = (process.argv[2] as ReplayScenario | undefined) ?? 'trending_win';
runReplay(arg).catch((err) => {
  console.error(err);
  process.exit(1);
});

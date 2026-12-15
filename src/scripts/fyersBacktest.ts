import { loadConfig } from '../config/env.js';
import { CopilotDatabase } from '../db/sqlite.js';
import { FyersProvider } from '../broker/fyersProvider.js';
import { resolveSymbol } from '../broker/symbolMapper.js';
import { NewsShield } from '../news/newsShield.js';
import { TradingStateMachine } from '../engine/stateMachine.js';
import { TelegramCopilotBot } from '../telegram/bot.js';
import { DashboardServer } from '../web/dashboardServer.js';
import type { MarketDataHandlers, MarketDataProvider } from '../broker/types.js';
import type { Candle } from '../types/index.js';
import { getIstDateString } from '../utils/time.js';

class HistoricalSliceProvider implements MarketDataProvider {
  readonly name = 'FYERS_HISTORICAL_REPLAY';
  constructor(private readonly warmupCandles: Candle[]) {}

  async getHistorical5mCandles(): Promise<Candle[]> {
    return this.warmupCandles;
  }

  async subscribe(_symbols: string[], _handlers: MarketDataHandlers): Promise<void> {}
  async unsubscribeAll(): Promise<void> {}
  async disconnect(): Promise<void> {}
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const rawSymbol = process.argv[2] ?? 'SBIN';
  const stepDelayMs = Number(process.argv[3] ?? 600);

  const config = loadConfig({
    TRADING_MODE: 'PAPER',
    SQLITE_DB_PATH: ':memory:',
  });

  if (!config.FYERS_APP_ID || !config.FYERS_ACCESS_TOKEN) {
    console.error('Missing FYERS_APP_ID or FYERS_ACCESS_TOKEN in .env');
    process.exit(1);
  }
  if (!config.TELEGRAM_BOT_TOKEN || !config.TELEGRAM_CHAT_ID) {
    console.error('Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID in .env');
    process.exit(1);
  }

  const resolved = resolveSymbol(rawSymbol);
  console.log(`\nFetching real FYERS historical 5m candles for ${resolved.fyersSymbol}...`);

  const fyers = new FyersProvider({
    appId: config.FYERS_APP_ID,
    accessToken: config.FYERS_ACCESS_TOKEN,
    redirectUri: config.FYERS_REDIRECT_URI,
  });

  const allCandles = await fyers.getHistorical5mCandles(resolved.fyersSymbol, 200);
  if (allCandles.length < 60) {
    console.error(`Not enough historical candles (${allCandles.length}) to replay.`);
    process.exit(1);
  }

  const latestDate = getIstDateString(allCandles[allCandles.length - 1].timestamp);
  const splitIdx = allCandles.findIndex((c) => getIstDateString(c.timestamp) === latestDate);
  const warmupEnd = splitIdx >= 55 ? splitIdx : Math.max(55, allCandles.length - 40);

  const warmupCandles = allCandles.slice(0, warmupEnd);
  const replayCandles = allCandles.slice(warmupEnd);

  console.log(
    `Loaded ${allCandles.length} candles | Warmup: ${warmupCandles.length} | Replaying ${replayCandles.length} candles from ${latestDate} (${stepDelayMs}ms/candle)`,
  );

  const db = new CopilotDatabase(':memory:');
  const broker = new HistoricalSliceProvider(warmupCandles);
  const bot = new TelegramCopilotBot(config.TELEGRAM_BOT_TOKEN, config.TELEGRAM_CHAT_ID);
  const newsShield = new NewsShield(db);

  let simNow = warmupCandles[warmupCandles.length - 1].timestamp;
  const machine = new TradingStateMachine(config, db, broker, newsShield, bot, () => simNow);
  await machine.init();
  bot.attachStateMachine(machine);

  const dashboard = new DashboardServer(machine, config.DASHBOARD_PORT);
  dashboard.start();
  bot.start();

  await bot.sendMessage(
    `🧪 *HISTORICAL REPLAY STARTED* (${latestDate})\nSymbol: ${resolved.rawInput} (${resolved.fyersSymbol})\nWarmup: ${warmupCandles.length} bars | Replaying ${replayCandles.length} 5m candles.\nOpen http://127.0.0.1:${config.DASHBOARD_PORT} to watch live!`,
  );

  await machine.watch(rawSymbol);

  for (const candle of replayCandles) {
    simNow = candle.timestamp;
    // Emit simulated intrabar ticks so SL / 1:1 Trail / 1:2 Target trigger realistically if IN_TRADE
    const tickPrices =
      candle.close >= candle.open
        ? [candle.open, candle.low, candle.high, candle.close]
        : [candle.open, candle.high, candle.low, candle.close];

    for (let i = 0; i < tickPrices.length; i++) {
      simNow = candle.timestamp + i * 60_000;
      await machine.handleTick({
        symbol: resolved.fyersSymbol,
        ltp: tickPrices[i],
        timestamp: simNow,
      });
      await sleep(Math.max(40, Math.floor(stepDelayMs / 4)));
    }

    simNow = candle.timestamp + 300_000;
    await machine.handle5mCandleClosed(resolved.fyersSymbol, candle);
    await sleep(stepDelayMs);
  }

  const summary = machine.getDailySummary();
  await bot.sendMessage(
    `✅ *HISTORICAL REPLAY COMPLETE* (${latestDate})\nTrades: ${summary.tradesCount} | Gross P&L: ₹${summary.grossPnl.toFixed(2)} | FYERS Charges: ₹${summary.totalCharges.toFixed(2)} | Net P&L: ₹${summary.netPnl.toFixed(2)}`,
  );
  console.log('\nReplay complete! Press Ctrl+C to exit.');
}

main().catch((err) => {
  console.error('Backtest error:', err);
  process.exit(1);
});

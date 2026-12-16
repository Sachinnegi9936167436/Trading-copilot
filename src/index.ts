import path from 'node:path';
import { loadConfig } from './config/env.js';
import { createDatabase } from './db/index.js';
import { FyersProvider } from './broker/fyersProvider.js';
import {
  exchangeFyersAuthCode,
  generateFyersAuthUrl,
  upsertEnvFileIfPresent,
} from './broker/fyersAuthHelper.js';
import { YahooUsProvider } from './broker/yahooUsProvider.js';
import { MockReplayProvider } from './broker/mockReplayProvider.js';
import { NewsShield } from './news/newsShield.js';
import { TradingStateMachine } from './engine/stateMachine.js';
import { TelegramCopilotBot } from './telegram/bot.js';
import { DashboardServer } from './web/dashboardServer.js';
import { getIstDateString, getIstMinutesOfDay, getIstWeekday } from './utils/time.js';

async function main(): Promise<void> {
  const isUsFlag = process.argv.includes('--us');
  const config = loadConfig(isUsFlag ? { MARKET: 'US', SQLITE_DB_PATH: './data/copilot-us.db' } : {});

  if (!config.TELEGRAM_BOT_TOKEN || !config.TELEGRAM_CHAT_ID) {
    console.error('Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID in .env');
    process.exit(1);
  }

  const db = await createDatabase(config);
  const bot = new TelegramCopilotBot(config.TELEGRAM_BOT_TOKEN, config.TELEGRAM_CHAT_ID);

  const savedToken = await db.loadFyersToken();
  const todayIst = getIstDateString();
  const hasTodaySavedToken =
    Boolean(savedToken?.token) && getIstDateString(savedToken!.updatedAt) === todayIst;
  const activeFyersToken = hasTodaySavedToken
    ? savedToken!.token
    : config.FYERS_ACCESS_TOKEN || savedToken?.token || '';

  const newsShield = new NewsShield(db, {
    onRssAlert: async (item) => {
      await bot.sendMessage(`📰 [${item.source}] (${item.severity}): ${item.title}`);
    },
  });

  const useLiveBroker =
    config.TRADING_MODE === 'LIVE_ASSIST' ||
    (Boolean(config.FYERS_APP_ID) && Boolean(activeFyersToken));

  const broker =
    config.MARKET === 'US'
      ? new YahooUsProvider()
      : useLiveBroker
        ? new FyersProvider({
            appId: config.FYERS_APP_ID,
            accessToken: activeFyersToken,
            redirectUri: config.FYERS_REDIRECT_URI,
          })
        : new MockReplayProvider('trending_win');

  const machine = new TradingStateMachine(config, db, broker, newsShield, bot);
  bot.attachStateMachine(machine);

  if (config.FYERS_APP_ID && config.FYERS_SECRET_KEY) {
    bot.attachAuthHandler({
      getAuthUrl: () => generateFyersAuthUrl(config.FYERS_APP_ID, config.FYERS_REDIRECT_URI),
      submitAuthCode: async (rawInput: string) => {
        const token = await exchangeFyersAuthCode(
          config.FYERS_APP_ID,
          config.FYERS_SECRET_KEY,
          config.FYERS_REDIRECT_URI,
          rawInput,
        );
        await db.saveFyersToken(token, Date.now());
        upsertEnvFileIfPresent(path.resolve(process.cwd(), '.env'), 'FYERS_ACCESS_TOKEN', token);

        if (broker instanceof FyersProvider) {
          await broker.updateAccessToken(token);
          return '✅ FYERS access token updated & saved! Live data is ready.';
        }
        return '✅ FYERS access token saved to DB! Restart in LIVE_ASSIST mode if currently using MockReplayProvider.';
      },
    });
  }

  const dashboard = new DashboardServer(machine, config.DASHBOARD_PORT, config.DASHBOARD_HOST);

  await machine.init();
  await machine.resumeSubscriptionsIfNeeded();
  machine.startCutoffMonitor(15_000);
  if (config.MARKET === 'NSE') {
    newsShield.startRssPolling(60_000);
  }
  dashboard.start();
  bot.start();

  // Scheduled Morning /auth reminder (08:45 IST) & EOD Summary (15:20 IST) on Mon-Fri
  let morningAuthSentDate = '';
  let eodReportSentDate = '';
  const dailyScheduler = setInterval(() => {
    const now = Date.now();
    const weekday = getIstWeekday(now);
    if (weekday === 0 || weekday === 6) return;

    const today = getIstDateString(now);
    const mins = getIstMinutesOfDay(now);

    if (
      config.MARKET === 'NSE' &&
      config.FYERS_APP_ID &&
      config.FYERS_SECRET_KEY &&
      mins >= 8 * 60 + 45 &&
      mins < 9 * 60 &&
      morningAuthSentDate !== today
    ) {
      morningAuthSentDate = today;
      const url = generateFyersAuthUrl(config.FYERS_APP_ID, config.FYERS_REDIRECT_URI);
      void bot
        .sendMessage(
          `☀️ Good Morning! Refresh your daily FYERS token before 09:15 IST:\n${url}\n\nThen reply: /auth <paste_url_or_code>`,
        )
        .catch(() => {});
    }

    if (mins >= 15 * 60 + 20 && mins < 15 * 60 + 35 && eodReportSentDate !== today) {
      eodReportSentDate = today;
      const sum = machine.getDailySummary();
      const wins = sum.trades.filter((t) => t.netPnl > 0).length;
      const winRate = sum.tradesCount > 0 ? ((wins / sum.tradesCount) * 100).toFixed(0) : '0';
      void bot
        .sendMessage(
          `📊 EOD SUMMARY (${sum.tradingDateIst})\nTrades: ${sum.tradesCount} | Wins: ${wins} (${winRate}%)\nGross P&L: ₹${sum.grossPnl.toFixed(2)}\nFYERS Charges: ₹${sum.totalCharges.toFixed(2)}\nNet P&L: ₹${sum.netPnl.toFixed(2)}`,
        )
        .catch(() => {});
    }
  }, 30_000);

  console.log(
    `FYERS Intraday Co-Pilot started | Mode: ${config.TRADING_MODE} | Provider: ${broker.name} | State: ${machine.getState()}`,
  );

  const shutdown = async () => {
    console.log('\nShutting down...');
    clearInterval(dailyScheduler);
    machine.stopCutoffMonitor();
    newsShield.stopRssPolling();
    await dashboard.stop();
    await broker.disconnect();
    await bot.stop();
    await db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});

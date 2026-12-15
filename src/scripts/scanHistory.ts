import { loadConfig } from '../config/env.js';
import { FyersProvider } from '../broker/fyersProvider.js';
import { YahooUsProvider } from '../broker/yahooUsProvider.js';
import { resolveSymbol, suggestOptionStrike } from '../broker/symbolMapper.js';
import { evaluateEntrySetup } from '../engine/strategy.js';
import { calculateFyersIntradayFees, calculateTradePnl } from '../engine/fees.js';
import { computeIndicatorSnapshot, MIN_CANDLES_FOR_INDICATORS } from '../indicators/index.js';
import { formatIstTime, getIstDateString, getIstMinutesOfDay, isAtOrAfterIstTime } from '../utils/time.js';
import { formatDirectionLabel, type Candle, type NewsStatus } from '../types/index.js';

const CLEAR_NEWS: NewsStatus = {
  severity: 'CLEAR',
  source: 'NONE',
  reason: 'Historical scan',
};

async function main(): Promise<void> {
  const isUs = process.argv.includes('--us');
  const todayOnly = process.argv.includes('--today');
  const rawSymbol = process.argv.find((a, idx) => idx >= 2 && !a.startsWith('--')) ?? (isUs ? 'NVDA' : 'SBIN');

  const cfg = loadConfig(isUs ? { MARKET: 'US' } : {});
  const resolved = resolveSymbol(rawSymbol, new Date(), cfg.MARKET);

  let candles: Candle[];
  if (cfg.MARKET === 'US') {
    const yahoo = new YahooUsProvider();
    candles = await yahoo.getHistorical5mCandles(resolved.fyersSymbol, 400);
  } else {
    if (!cfg.FYERS_APP_ID || !cfg.FYERS_ACCESS_TOKEN) {
      console.error('Missing FYERS_APP_ID or FYERS_ACCESS_TOKEN in .env');
      process.exit(1);
    }
    const fyers = new FyersProvider({
      appId: cfg.FYERS_APP_ID,
      accessToken: cfg.FYERS_ACCESS_TOKEN,
      redirectUri: cfg.FYERS_REDIRECT_URI,
    });
    candles = await fyers.getHistorical5mCandles(resolved.fyersSymbol, 400);
  }

  const latestTs = candles[candles.length - 1].timestamp;
  const latestDateIst = getIstDateString(latestTs);
  console.log(
    `\n=== ${todayOnly ? "Today's" : '5-Day'} Setup & Profit Scan: ${resolved.fyersSymbol} (${candles.length} 5m candles, latest: ${latestDateIst} ${formatIstTime(latestTs)}) ===\n`,
  );

  let totalNet = 0;
  let wins = 0;
  let breakevens = 0;
  let losses = 0;
  let i = MIN_CANDLES_FOR_INDICATORS;

  while (i < candles.length - 1) {
    const barDateIst = getIstDateString(candles[i].timestamp);
    if (todayOnly && barDateIst !== latestDateIst) {
      i++;
      continue;
    }

    if (cfg.MARKET === 'NSE') {
      const minIst = getIstMinutesOfDay(candles[i].timestamp);
      if (minIst < 9 * 60 + 30 || minIst > 14 * 60 + 45) {
        i++;
        continue;
      }
    }

    const window = candles.slice(Math.max(0, i - 100), i + 1);
    const evalRes = evaluateEntrySetup(
      resolved.fyersSymbol,
      resolved.rawInput,
      window,
      CLEAR_NEWS,
      {
        totalCapital: cfg.TOTAL_CAPITAL,
        maxRiskPerTrade: cfg.MAX_RISK_PER_TRADE,
        minRiskReward: cfg.MIN_RISK_REWARD,
      },
      resolved.isOption,
      Boolean(resolved.isIndexSpot),
    );

    if (!evalRes.setup) {
      i++;
      continue;
    }

    const setup = evalRes.setup;
    const isLong = setup.direction === 'LONG';
    let currentSl = setup.stopLoss;
    let breakevenMoved = false;
    let exitPrice = candles[candles.length - 1].close;
    let outcome = 'OPEN_NOW';
    let exitIdx = candles.length - 1;

    for (let j = i + 1; j < candles.length; j++) {
      const bar = candles[j];
      const sameDay = getIstDateString(bar.timestamp) === getIstDateString(setup.createdAt);

      if (cfg.MARKET === 'NSE' && (!sameDay || isAtOrAfterIstTime(bar.timestamp, cfg.INTRADAY_CUTOFF_IST))) {
        exitPrice = bar.open;
        outcome = 'CUTOFF_1510';
        exitIdx = j;
        break;
      }

      const slHit = isLong ? bar.low <= currentSl : bar.high >= currentSl;
      if (slHit) {
        exitPrice = currentSl;
        outcome = breakevenMoved ? 'BREAKEVEN_SL' : 'HARD_SL';
        exitIdx = j;
        break;
      }

      const trailHit = isLong ? bar.high >= setup.trailLevel : bar.low <= setup.trailLevel;
      if (!breakevenMoved && trailHit) {
        breakevenMoved = true;
        const estFees = calculateFyersIntradayFees(
          setup.entryPrice,
          setup.entryPrice,
          setup.qty,
          setup.direction,
        ).totalCharges;
        const feeBuffer = Math.ceil((estFees / setup.qty) * 100) / 100;
        currentSl = isLong
          ? Number((setup.entryPrice + feeBuffer).toFixed(2))
          : Number((setup.entryPrice - feeBuffer).toFixed(2));
      }

      const targetHit = isLong ? bar.high >= setup.targetPrice : bar.low <= setup.targetPrice;
      if (targetHit) {
        exitPrice = setup.targetPrice;
        outcome = 'PROFIT_1_2_TARGET';
        exitIdx = j;
        break;
      }
    }

    const pnl = calculateTradePnl(setup.entryPrice, exitPrice, setup.qty, setup.direction);
    totalNet += pnl.netPnl;
    if (outcome === 'PROFIT_1_2_TARGET') wins++;
    else if (outcome === 'BREAKEVEN_SL') breakevens++;
    else if (outcome === 'HARD_SL') losses++;

    const dateStr = getIstDateString(setup.createdAt);
    const timeStr = formatIstTime(setup.createdAt);
    const optTag = resolved.isIndexSpot
      ? ` | Buy: ${suggestOptionStrike(resolved.rawInput, setup.entryPrice, setup.direction).contractSymbol}`
      : '';
    console.log(
      `[${dateStr} ${timeStr}] ${formatDirectionLabel(setup.direction)} ${setup.qty}x @ ${setup.entryPrice.toFixed(2)} | SL ${setup.stopLoss.toFixed(2)} | Tgt ${setup.targetPrice.toFixed(2)}${optTag} -> ${outcome} @ ${exitPrice.toFixed(2)} | Net: ${pnl.netPnl >= 0 ? '+' : ''}₹${pnl.netPnl.toFixed(2)}`,
    );

    i = exitIdx + 1;
  }

  const totalTrades = wins + breakevens + losses;
  console.log(`\nSummary: ${totalTrades} closed setups | 1:2 Wins: ${wins} | Breakevens: ${breakevens} | Hard SL: ${losses} | Net P&L: ₹${totalNet.toFixed(2)}`);

  if (candles.length >= MIN_CANDLES_FOR_INDICATORS) {
    const snap = computeIndicatorSnapshot(candles.slice(-100));
    const lastClose = candles[candles.length - 1].close;
    console.log(
      `Latest Bar: Close=${lastClose.toFixed(2)} | VWAP=${snap.vwap.toFixed(2)} | EMA20=${snap.ema20.toFixed(2)} | EMA50=${snap.ema50.toFixed(2)} | RSI(14)=${snap.rsi14.toFixed(1)} | VolRatio=${snap.volumeRatio.toFixed(2)}x\n`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

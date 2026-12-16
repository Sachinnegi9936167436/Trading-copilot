import crypto from 'node:crypto';
import {
  formatDirectionLabel,
  type Candle,
  CompletedTrade,
  DailySummary,
  EngineState,
  OpenTrade,
  PersistedEngineSnapshot,
  ResolvedSymbol,
  Tick,
  TradeSetup,
  TradingMode,
} from '../types/index.js';
import type { AppConfig } from '../config/env.js';
import { buildDailySummary, type CopilotStore } from '../db/index.js';
import type { MarketDataProvider } from '../broker/types.js';
import { resolveSymbol, suggestOptionStrike } from '../broker/symbolMapper.js';
import { evaluateEntrySetup } from './strategy.js';
import { calculateFyersIntradayFees, calculateTradePnl } from './fees.js';
import {
  calculateEmaSeries,
  calculateKeyLevels,
  calculateLatestEma,
  calculateRsiSeries,
  calculateSessionVwapSeries,
  computeIndicatorSnapshot,
  MIN_CANDLES_FOR_INDICATORS,
} from '../indicators/index.js';
import type { NewsShield } from '../news/newsShield.js';
import { getIstDateString, getIstMinutesOfDay, isAtOrAfterIstTime } from '../utils/time.js';

export interface Notifier {
  sendMessage(text: string): Promise<void>;
  sendSetupCard(setup: TradeSetup): Promise<void>;
}

export class TradingStateMachine {
  private state: EngineState = 'IDLE';
  private tradingDateIst: string;
  private watchedSymbol: ResolvedSymbol | null = null;
  private pendingSetup: TradeSetup | null = null;
  private openTrade: OpenTrade | null = null;
  private lockoutReason: string | null = null;
  private todayTrades: CompletedTrade[] = [];
  private initialized = false;
  private candleHistory5m: Candle[] = [];
  private formingCandle5m: Candle | null = null;
  private lastLtp: number | null = null;
  private readonly tfCache = new Map<string, { fetchedAt: number; candles: Candle[] }>();
  private niftyTrendCache: { fetchedAt: number; trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' } | null = null;
  private cutoffTimer: NodeJS.Timeout | null = null;
  private readonly updateListeners = new Set<() => void>();

  constructor(
    private readonly config: AppConfig,
    private readonly db: CopilotStore,
    private readonly broker: MarketDataProvider,
    private readonly newsShield: NewsShield,
    private readonly notifier: Notifier,
    private readonly nowFn: () => number = () => Date.now(),
  ) {
    this.tradingDateIst = getIstDateString(this.nowFn());
  }

  /**
   * Loads persisted engine state and today's completed trades from the configured store.
   */
  async init(): Promise<void> {
    if (this.initialized) return;
    await this.restoreFromDb();
    this.initialized = true;
  }

  getState(): EngineState {
    this.checkDayRollover();
    return this.state;
  }

  getSnapshot(): PersistedEngineSnapshot {
    this.checkDayRollover();
    return {
      state: this.state,
      tradingDateIst: this.tradingDateIst,
      watchedSymbol: this.watchedSymbol,
      pendingSetup: this.pendingSetup,
      openTrade: this.openTrade,
      lockoutReason: this.lockoutReason,
      updatedAt: this.nowFn(),
    };
  }

  subscribeUpdates(listener: () => void): () => void {
    this.updateListeners.add(listener);
    return () => {
      this.updateListeners.delete(listener);
    };
  }

  private emitUpdate(): void {
    for (const listener of this.updateListeners) {
      try {
        listener();
      } catch {
        // ignore listener errors
      }
    }
  }

  private persist(): void {
    void this.db
      .saveEngineSnapshot({
        state: this.state,
        tradingDateIst: this.tradingDateIst,
        watchedSymbol: this.watchedSymbol,
        pendingSetup: this.pendingSetup,
        openTrade: this.openTrade,
        lockoutReason: this.lockoutReason,
        updatedAt: this.nowFn(),
      })
      .catch((err) => {
        console.error('Failed to persist engine snapshot:', err);
      });
    this.emitUpdate();
  }

  private async restoreFromDb(): Promise<void> {
    const saved = await this.db.loadEngineSnapshot();
    const today = getIstDateString(this.nowFn());

    if (!saved) {
      this.todayTrades = await this.db.getTradesByDate(this.tradingDateIst);
      this.persist();
      return;
    }

    // If saved state is from a previous trading day, reset LOCKED_OUT / WATCHING to IDLE
    if (saved.tradingDateIst !== today && saved.state !== 'IN_TRADE') {
      this.state = 'IDLE';
      this.tradingDateIst = today;
      this.watchedSymbol = null;
      this.pendingSetup = null;
      this.openTrade = null;
      this.lockoutReason = null;
      this.todayTrades = await this.db.getTradesByDate(this.tradingDateIst);
      this.persist();
      return;
    }

    this.state = saved.state;
    this.tradingDateIst = saved.tradingDateIst;
    this.watchedSymbol = saved.watchedSymbol;
    this.pendingSetup = saved.pendingSetup;
    this.openTrade = saved.openTrade;
    this.lockoutReason = saved.lockoutReason;
    this.todayTrades = await this.db.getTradesByDate(this.tradingDateIst);
  }

  /** Resumes active broker subscriptions after a process restart */
  async resumeSubscriptionsIfNeeded(): Promise<void> {
    await this.init();
    if (this.state === 'WATCHING' && this.watchedSymbol) {
      try {
        await this.startWatchingSubscription(this.watchedSymbol);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`Failed to resume WATCHING for ${this.watchedSymbol.fyersSymbol}: ${msg}. Resetting to IDLE.`);
        this.state = 'IDLE';
        this.watchedSymbol = null;
        this.pendingSetup = null;
        this.newsShield.setWatchedSymbol(null);
        this.persist();
      }
    } else if (this.state === 'IN_TRADE' && this.openTrade) {
      await this.startInTradeSubscription(this.openTrade.symbol);
    }
  }

  startCutoffMonitor(intervalMs = 15_000): void {
    this.stopCutoffMonitor();
    this.cutoffTimer = setInterval(() => {
      void this.checkIntradayCutoff(this.nowFn());
    }, intervalMs);
  }

  stopCutoffMonitor(): void {
    if (this.cutoffTimer) {
      clearInterval(this.cutoffTimer);
      this.cutoffTimer = null;
    }
  }

  private checkDayRollover(): void {
    const today = getIstDateString(this.nowFn());
    if (today !== this.tradingDateIst) {
      this.tradingDateIst = today;
      this.todayTrades = [];
      if (this.state === 'LOCKED_OUT') {
        this.state = 'IDLE';
        this.lockoutReason = null;
        this.watchedSymbol = null;
        this.pendingSetup = null;
        this.persist();
      }
    }
  }

  /**
   * IDLE -> WATCHING
   */
  async watch(rawSymbolInput: string): Promise<{ ok: boolean; message: string }> {
    this.checkDayRollover();

    if (this.state === 'LOCKED_OUT') {
      return {
        ok: false,
        message: `LOCKED_OUT: ${this.lockoutReason ?? 'Daily limit reached'}. Trading resumes next IST trading day.`,
      };
    }

    if (this.state === 'IN_TRADE') {
      return {
        ok: false,
        message: `Cannot switch symbol while IN_TRADE (${this.openTrade?.symbol}). Exit or /cancel first.`,
      };
    }

    if (this.state === 'WATCHING') {
      return {
        ok: false,
        message: `Already watching ${this.watchedSymbol?.rawInput} (${this.watchedSymbol?.fyersSymbol}). Send /cancel first to switch.`,
      };
    }

    const resolved = resolveSymbol(rawSymbolInput, new Date(this.nowFn()), this.config.MARKET);
    this.watchedSymbol = resolved;
    this.pendingSetup = null;
    this.state = 'WATCHING';
    this.newsShield.setWatchedSymbol(resolved.rawInput);
    this.persist();

    try {
      await this.startWatchingSubscription(resolved);
    } catch (err) {
      this.state = 'IDLE';
      this.watchedSymbol = null;
      this.pendingSetup = null;
      this.newsShield.setWatchedSymbol(null);
      this.persist();
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        message: `Failed to watch ${resolved.rawInput} (${resolved.fyersSymbol}): ${msg}`,
      };
    }

    return {
      ok: true,
      message: `Now WATCHING ${resolved.rawInput} (${resolved.subscriptions.join(', ')}) in ${this.config.TRADING_MODE} mode. Loaded ${this.candleHistory5m.length} 5m warmup candles.`,
    };
  }

  private async startWatchingSubscription(resolved: ResolvedSymbol): Promise<void> {
    this.candleHistory5m = await this.broker.getHistorical5mCandles(resolved.fyersSymbol, 100);
    await this.broker.subscribe(resolved.subscriptions, {
      onTick: (tick) => this.handleTick(tick),
      onCandle1mClosed: (sym, candle) => this.handle1mCandleClosed(sym, candle),
      onCandle5mClosed: (sym, candle) => this.handle5mCandleClosed(sym, candle),
      onAuthError: async (_code, msg) => {
        await this.notifier.sendMessage(`⚠️ ${msg}`);
      },
      onError: async (err) => {
        await this.notifier.sendMessage(`⚠️ Market data error: ${err.message}`);
      },
    });
  }

  private async startInTradeSubscription(symbol: string): Promise<void> {
    // Load target symbol's own 5m candles when switching from spot index to an option contract
    if (this.watchedSymbol?.fyersSymbol !== symbol || this.candleHistory5m.length === 0) {
      try {
        const candles = await this.broker.getHistorical5mCandles(symbol, 100);
        if (candles.length > 0) {
          this.candleHistory5m = candles;
        }
      } catch {
        // Keep existing history if option history is temporarily unavailable
      }
    }

    // Unsubscribe from entry scanning and monitor ONLY the active trade symbol
    await this.broker.unsubscribeAll();
    await this.broker.subscribe([symbol], {
      onTick: (tick) => this.handleTick(tick),
      onCandle1mClosed: (sym, candle) => this.handle1mCandleClosed(sym, candle),
      onCandle5mClosed: (sym, candle) => this.handle5mCandleClosed(sym, candle),
      onAuthError: async (_code, msg) => {
        await this.notifier.sendMessage(`⚠️ ${msg}`);
      },
      onError: async (err) => {
        await this.notifier.sendMessage(`⚠️ Market data error: ${err.message}`);
      },
    });
    this.emitUpdate();
  }

  /**
   * WATCHING -> IN_TRADE
   */
  async enterTrade(actualFillPrice?: number): Promise<{ ok: boolean; message: string }> {
    if (this.state !== 'WATCHING' || !this.pendingSetup) {
      return {
        ok: false,
        message: 'No active trade setup to enter. Wait for a valid setup card while WATCHING.',
      };
    }

    const setup = this.pendingSetup;
    const fill = actualFillPrice !== undefined && actualFillPrice > 0 ? actualFillPrice : setup.entryPrice;

    // Recompute 1:1 trail and 1:2 target relative to actual fill price while keeping structural SL
    const riskPerShare = Math.abs(fill - setup.stopLoss);
    const trailLevel =
      setup.direction === 'LONG'
        ? Number((fill + riskPerShare).toFixed(2))
        : Number((fill - riskPerShare).toFixed(2));
    const targetPrice =
      setup.direction === 'LONG'
        ? Number((fill + riskPerShare * this.config.MIN_RISK_REWARD).toFixed(2))
        : Number((fill - riskPerShare * this.config.MIN_RISK_REWARD).toFixed(2));

    const trade: OpenTrade = {
      id: setup.id,
      symbol: setup.symbol,
      rawSymbol: setup.rawSymbol,
      direction: setup.direction,
      entryPrice: fill,
      initialStopLoss: setup.stopLoss,
      currentStopLoss: setup.stopLoss,
      trailLevel,
      targetPrice,
      qty: setup.qty,
      breakevenMoved: false,
      enteredAt: this.nowFn(),
      mode: this.config.TRADING_MODE,
      alertsSent: [],
    };

    this.openTrade = trade;
    this.pendingSetup = null;
    this.state = 'IN_TRADE';
    this.persist();

    await this.startInTradeSubscription(trade.symbol);

    const msg = `✅ IN_TRADE [${trade.mode}]: ${formatDirectionLabel(trade.direction)} ${trade.qty} ${trade.rawSymbol} @ ₹${trade.entryPrice.toFixed(2)} | SL: ₹${trade.currentStopLoss.toFixed(2)} | Trail(1:1): ₹${trade.trailLevel.toFixed(2)} | Target(1:2): ₹${trade.targetPrice.toFixed(2)}`;
    await this.notifier.sendMessage(msg);
    return { ok: true, message: msg };
  }

  /**
   * Skips current pending setup while staying in WATCHING
   */
  async skipSetup(): Promise<{ ok: boolean; message: string }> {
    if (this.state !== 'WATCHING' || !this.pendingSetup) {
      return { ok: false, message: 'No pending setup to skip.' };
    }
    const skippedId = this.pendingSetup.id;
    const wasOptionSetup = this.watchedSymbol?.isIndexSpot && this.pendingSetup.symbol !== this.watchedSymbol.fyersSymbol;
    this.pendingSetup = null;
    this.persist();
    if (wasOptionSetup && this.watchedSymbol) {
      this.formingCandle5m = null;
      this.lastLtp = null;
      await this.startWatchingSubscription(this.watchedSymbol);
    }
    return { ok: true, message: `Skipped setup ${skippedId.slice(0, 8)}. Continuing to watch ${this.watchedSymbol?.rawInput}.` };
  }

  /**
   * Updates SL manually while IN_TRADE
   */
  async moveStopLoss(newSl: number): Promise<{ ok: boolean; message: string }> {
    if (this.state !== 'IN_TRADE' || !this.openTrade) {
      return { ok: false, message: 'Not currently IN_TRADE.' };
    }
    if (newSl <= 0) {
      return { ok: false, message: 'Stop-loss price must be positive.' };
    }
    this.openTrade.currentStopLoss = Number(newSl.toFixed(2));
    this.persist();
    return {
      ok: true,
      message: `Updated virtual SL for ${this.openTrade.rawSymbol} to ₹${this.openTrade.currentStopLoss.toFixed(2)}.`,
    };
  }

  /**
   * Exits open trade (manual /exited <PRICE> or PAPER auto-exit) and transitions to IDLE or LOCKED_OUT
   */
  async exitTrade(
    exitPrice: number,
    exitReason = 'MANUAL_EXIT',
  ): Promise<{ ok: boolean; message: string; trade?: CompletedTrade }> {
    if (this.state !== 'IN_TRADE' || !this.openTrade) {
      return { ok: false, message: 'No open trade to exit.' };
    }
    if (exitPrice <= 0) {
      return { ok: false, message: 'Exit price must be positive.' };
    }

    const trade = this.openTrade;
    const exitedAt = this.nowFn();
    const { grossPnl, charges, netPnl } = calculateTradePnl(
      trade.entryPrice,
      exitPrice,
      trade.qty,
      trade.direction,
    );

    const completed: CompletedTrade = {
      id: trade.id,
      tradingDateIst: this.tradingDateIst,
      symbol: trade.symbol,
      rawSymbol: trade.rawSymbol,
      direction: trade.direction,
      entryPrice: trade.entryPrice,
      exitPrice: Number(exitPrice.toFixed(2)),
      qty: trade.qty,
      grossPnl,
      charges,
      netPnl,
      exitReason,
      mode: trade.mode,
      enteredAt: trade.enteredAt,
      exitedAt,
    };

    await this.db.insertCompletedTrade(completed);
    this.todayTrades.push(completed);
    this.openTrade = null;
    this.watchedSymbol = null;
    this.pendingSetup = null;
    this.newsShield.setWatchedSymbol(null);
    await this.broker.unsubscribeAll();

    // Check daily lockout rules: MAX_TRADES_PER_DAY (>0) OR netPnl <= -MAX_DAILY_LOSS
    const summary = buildDailySummary(this.tradingDateIst, this.todayTrades, false);
    if (this.config.MAX_TRADES_PER_DAY > 0 && summary.tradesCount >= this.config.MAX_TRADES_PER_DAY) {
      this.state = 'LOCKED_OUT';
      this.lockoutReason = `Max trades per day (${this.config.MAX_TRADES_PER_DAY}) reached`;
    } else if (summary.netPnl <= -Math.abs(this.config.MAX_DAILY_LOSS)) {
      this.state = 'LOCKED_OUT';
      this.lockoutReason = `Max daily loss limit (₹${this.config.MAX_DAILY_LOSS}) breached (Net P&L: ₹${summary.netPnl.toFixed(2)})`;
    } else {
      this.state = 'IDLE';
      this.lockoutReason = null;
    }

    this.persist();

    const msg =
      `🏁 TRADE CLOSED (${exitReason}) [${completed.mode}]\n` +
      `${formatDirectionLabel(completed.direction)} ${completed.qty} ${completed.rawSymbol}\n` +
      `Entry: ₹${completed.entryPrice.toFixed(2)} → Exit: ₹${completed.exitPrice.toFixed(2)}\n` +
      `Gross P&L: ₹${completed.grossPnl.toFixed(2)} | FYERS Charges: ₹${completed.charges.totalCharges.toFixed(2)} | Net P&L: ₹${completed.netPnl.toFixed(2)}\n` +
      `State → ${this.state}${this.lockoutReason ? ` (${this.lockoutReason})` : ''}`;

    await this.notifier.sendMessage(msg);
    return { ok: true, message: msg, trade: completed };
  }

  /**
   * Cancels watching or pending setup -> IDLE
   */
  async cancel(): Promise<{ ok: boolean; message: string }> {
    if (this.state === 'LOCKED_OUT') {
      return { ok: false, message: `LOCKED_OUT: ${this.lockoutReason}` };
    }
    if (this.state === 'IN_TRADE') {
      return {
        ok: false,
        message: 'Cannot /cancel while IN_TRADE. Use /exited <PRICE> to close the open trade.',
      };
    }

    this.watchedSymbol = null;
    this.pendingSetup = null;
    this.candleHistory5m = [];
    this.formingCandle5m = null;
    this.lastLtp = null;
    this.state = 'IDLE';
    this.newsShield.setWatchedSymbol(null);
    await this.broker.unsubscribeAll();
    this.persist();

    return { ok: true, message: 'Returned to IDLE. Zero active subscriptions.' };
  }

  getDailySummary(): DailySummary {
    this.checkDayRollover();
    return buildDailySummary(this.tradingDateIst, this.todayTrades, this.state === 'LOCKED_OUT');
  }

  getChartPayload() {
    this.checkDayRollover();
    return this.buildChartPayload(this.candleHistory5m, 5);
  }

  /**
   * Returns chart payload for a requested timeframe (1, 5, 10, 15, 30, or 60 minutes).
   */
  async getChartPayloadForTimeframe(tfMinutes: number) {
    this.checkDayRollover();
    const validTf = [1, 5, 10, 15, 30, 60].includes(tfMinutes) ? tfMinutes : 5;
    if (validTf === 5) {
      return this.buildChartPayload(this.candleHistory5m, 5);
    }

    const activeSymbol = this.openTrade?.symbol ?? this.pendingSetup?.symbol ?? this.watchedSymbol?.fyersSymbol;
    if (!activeSymbol) {
      return this.buildChartPayload([], validTf);
    }

    const cacheKey = `${activeSymbol}:${validTf}`;
    const now = this.nowFn();
    const cached = this.tfCache.get(cacheKey);
    let baseCandles: Candle[];

    if (cached && now - cached.fetchedAt < 15_000) {
      baseCandles = cached.candles;
    } else if (this.broker.getHistoricalCandles) {
      baseCandles = await this.broker.getHistoricalCandles(activeSymbol, validTf, 120);
      this.tfCache.set(cacheKey, { fetchedAt: now, candles: baseCandles });
    } else if (validTf > 5) {
      // Fallback aggregation from 5m candles for providers without multi-TF history (e.g. MockReplayProvider)
      const bucketMs = validTf * 60_000;
      const buckets = new Map<number, Candle>();
      for (const c of this.candleHistory5m) {
        const b = Math.floor(c.timestamp / bucketMs) * bucketMs;
        const ex = buckets.get(b);
        if (!ex) buckets.set(b, { ...c, timestamp: b });
        else {
          ex.high = Math.max(ex.high, c.high);
          ex.low = Math.min(ex.low, c.low);
          ex.close = c.close;
          ex.volume += c.volume;
        }
      }
      baseCandles = Array.from(buckets.values()).sort((a, b) => a.timestamp - b.timestamp);
    } else {
      baseCandles = [...this.candleHistory5m];
    }

    return this.buildChartPayload(baseCandles, validTf);
  }

  private buildChartPayload(sourceCandles: Candle[], timeframeMinutes: number) {
    const rawCandles = sourceCandles.map((c) => ({ ...c }));
    const bucketMs = timeframeMinutes * 60_000;
    const livePrice = this.formingCandle5m?.close ?? this.lastLtp;

    if (livePrice !== null && rawCandles.length > 0) {
      const nowBucket = Math.floor(this.nowFn() / bucketMs) * bucketMs;
      const last = rawCandles[rawCandles.length - 1];
      if (last.timestamp >= nowBucket) {
        last.high = Math.max(last.high, livePrice);
        last.low = Math.min(last.low, livePrice);
        last.close = livePrice;
      } else {
        rawCandles.push({
          timestamp: nowBucket,
          open: this.formingCandle5m?.open ?? livePrice,
          high: Math.max(this.formingCandle5m?.high ?? livePrice, livePrice),
          low: Math.min(this.formingCandle5m?.low ?? livePrice, livePrice),
          close: livePrice,
          volume: this.formingCandle5m?.volume ?? 0,
        });
      }
    }

    // Ensure strictly ascending unique timestamps in seconds for Lightweight Charts
    const dedupMap = new Map<number, Candle>();
    for (const c of rawCandles) {
      dedupMap.set(Math.floor(c.timestamp / 1000), c);
    }
    const allCandles = Array.from(dedupMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, c]) => c);

    const closes = allCandles.map((c) => c.close);
    const vwap = allCandles.length > 0 ? calculateSessionVwapSeries(allCandles) : [];
    const ema20 = allCandles.length >= 20 ? calculateEmaSeries(closes, 20) : [];
    const ema50 = allCandles.length >= 50 ? calculateEmaSeries(closes, 50) : [];
    const rsi14 = allCandles.length > 14 ? calculateRsiSeries(closes, 14) : [];

    const activeSymbol = this.openTrade?.symbol ?? this.pendingSetup?.symbol ?? this.watchedSymbol?.fyersSymbol ?? '';
    const newsStatus = activeSymbol
      ? this.newsShield.evaluate(activeSymbol, this.nowFn())
      : { severity: 'CLEAR' as const, source: 'NONE' as const, reason: 'Idle' };
    const keyLevels = calculateKeyLevels(this.candleHistory5m, this.nowFn());

    return {
      state: this.state,
      mode: this.config.TRADING_MODE,
      market: this.config.MARKET,
      maxTradesPerDay: this.config.MAX_TRADES_PER_DAY,
      timeframeMinutes,
      tradingDateIst: this.tradingDateIst,
      keyLevels,
      watchedSymbol: this.watchedSymbol,
      lastLtp: this.lastLtp ?? allCandles[allCandles.length - 1]?.close ?? null,
      pendingSetup: this.pendingSetup,
      openTrade: this.openTrade,
      lockoutReason: this.lockoutReason,
      dailySummary: buildDailySummary(
        this.tradingDateIst,
        this.todayTrades,
        this.state === 'LOCKED_OUT',
      ),
      newsStatus,
      candles: allCandles.map((c, idx) => ({
        time: Math.floor(c.timestamp / 1000),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        vwap: Number.isFinite(vwap[idx]) ? Number(vwap[idx].toFixed(2)) : null,
        ema20: Number.isFinite(ema20[idx]) ? Number(ema20[idx].toFixed(2)) : null,
        ema50: Number.isFinite(ema50[idx]) ? Number(ema50[idx].toFixed(2)) : null,
        rsi14: Number.isFinite(rsi14[idx]) ? Number(rsi14[idx].toFixed(2)) : null,
      })),
    };
  }

  async handle1mCandleClosed(symbol: string, candle: Candle): Promise<void> {
    const shock = this.newsShield.record1mCandle(symbol, candle);
    if (shock.shocked && this.state === 'IN_TRADE' && this.openTrade?.symbol === symbol) {
      const alertKey = 'VOLATILITY_SHOCK';
      if (!this.openTrade.alertsSent.includes(alertKey)) {
        this.openTrade.alertsSent.push(alertKey);
        this.persist();
        await this.notifier.sendMessage(
          `🚨 VOLATILITY / NEWS SHOCK on ${this.openTrade.rawSymbol}: ${shock.reason}. Consider immediate exit!`,
        );
      }
    }
  }

  async handle5mCandleClosed(symbol: string, candle: Candle): Promise<void> {
    if (
      this.watchedSymbol &&
      symbol !== this.watchedSymbol.fyersSymbol &&
      this.pendingSetup?.symbol !== symbol &&
      this.openTrade?.symbol !== symbol
    ) {
      return;
    }

    this.candleHistory5m.push(candle);
    if (this.candleHistory5m.length > 200) {
      this.candleHistory5m.shift();
    }
    this.formingCandle5m = null;
    this.emitUpdate();

    if (this.state === 'WATCHING' && this.watchedSymbol && symbol === this.watchedSymbol.fyersSymbol) {
      if (this.pendingSetup) return; // Wait for user to Enter or Skip current setup

      if (this.config.MARKET === 'NSE') {
        const minIst = getIstMinutesOfDay(candle.timestamp);
        if (minIst < 9 * 60 + 30 || minIst > 14 * 60 + 45) {
          return; // Skip opening-bell whipsaw (<09:30 IST) and late-day entries (>14:45 IST)
        }
      }

      const newsStatus = this.newsShield.evaluate(symbol, candle.timestamp);
      const niftyTrend =
        this.config.MARKET === 'NSE' && !this.watchedSymbol.isIndexSpot
          ? await this.getNiftyBroadTrend()
          : 'NEUTRAL';

      const evaluation = evaluateEntrySetup(
        this.watchedSymbol.fyersSymbol,
        this.watchedSymbol.rawInput,
        this.candleHistory5m,
        newsStatus,
        {
          totalCapital: this.config.TOTAL_CAPITAL,
          maxRiskPerTrade: this.config.MAX_RISK_PER_TRADE,
          minRiskReward: this.config.MIN_RISK_REWARD,
        },
        this.watchedSymbol.isOption,
        Boolean(this.watchedSymbol.isIndexSpot),
        { niftyTrend },
      );

      if (evaluation.setup) {
        if (this.watchedSymbol.isIndexSpot) {
          const suggestion = this.broker.getOptionChainSuggestion
            ? await this.broker.getOptionChainSuggestion(
                this.watchedSymbol.fyersSymbol,
                this.watchedSymbol.rawInput,
                evaluation.setup.entryPrice,
                evaluation.setup.direction,
              )
            : suggestOptionStrike(
                this.watchedSymbol.rawInput,
                evaluation.setup.entryPrice,
                evaluation.setup.direction,
              );
          if (suggestion) {
            if (suggestion.premiumLtp !== undefined) {
              const delta = suggestion.selectedMode === 'ITM' ? 0.65 : 0.5;
              const spotRisk = Math.abs(evaluation.setup.entryPrice - evaluation.setup.stopLoss);
              const spotReward = Math.abs(evaluation.setup.targetPrice - evaluation.setup.entryPrice);
              const optEntry = Number(suggestion.premiumLtp.toFixed(2));
              const optSl = Number(Math.max(1, optEntry - spotRisk * delta).toFixed(2));
              const optRisk = Math.max(0.5, Number((optEntry - optSl).toFixed(2)));
              const optTrail = Number((optEntry + optRisk).toFixed(2));
              const optTarget = Number(
                (optEntry + Math.max(optRisk * this.config.MIN_RISK_REWARD, spotReward * delta)).toFixed(2),
              );

              suggestion.estimatedOptionSl = optSl;
              suggestion.estimatedOptionTarget = optTarget;

              // Promote the setup to the actual Option Contract (CE or PE buy = LONG premium)
              const optLabel = `${this.watchedSymbol.rawInput} ${suggestion.strike} ${suggestion.optionType}`;
              evaluation.setup = {
                ...evaluation.setup,
                symbol: suggestion.contractSymbol,
                rawSymbol: optLabel,
                direction: 'LONG',
                entryPrice: optEntry,
                stopLoss: optSl,
                trailLevel: optTrail,
                targetPrice: optTarget,
                qty: suggestion.lotSize,
                riskAmount: Number((optRisk * suggestion.lotSize).toFixed(2)),
                rewardAmount: Number(((optTarget - optEntry) * suggestion.lotSize).toFixed(2)),
                estimatedCharges: calculateFyersIntradayFees(
                  optEntry,
                  optTarget,
                  suggestion.lotSize,
                  'LONG',
                ),
                optionSuggestion: suggestion,
              };

              // Switch live chart & subscription to the Option Contract so user sees its live chart
              try {
                this.formingCandle5m = null;
                await this.startInTradeSubscription(suggestion.contractSymbol);
                this.lastLtp = optEntry;
              } catch {
                // Keep spot chart if option history/subscription fails
              }
            } else if (this.broker.name !== 'MOCK_REPLAY') {
              console.warn(
                `Option chain did not return live premium LTP for ${this.watchedSymbol.rawInput}; skipping spot-only trade.`,
              );
              return;
            } else {
              evaluation.setup.optionSuggestion = suggestion;
            }
          }
        }
        const riskAssessment = this.classifySetupRisk(evaluation.setup, newsStatus);
        evaluation.setup.riskLevel = riskAssessment.level;
        evaluation.setup.riskReasons = riskAssessment.reasons;
        this.pendingSetup = evaluation.setup;
        this.persist();
        await this.notifier.sendSetupCard(evaluation.setup);
      }
      return;
    }

    if (this.state === 'IN_TRADE' && this.openTrade && symbol === this.openTrade.symbol) {
      if (this.candleHistory5m.length >= MIN_CANDLES_FOR_INDICATORS) {
        const snap = computeIndicatorSnapshot(this.candleHistory5m);
        const isLong = this.openTrade.direction === 'LONG';
        const invalidated = isLong
          ? candle.close < snap.vwap && candle.close < snap.ema20
          : candle.close > snap.vwap && candle.close > snap.ema20;

        if (invalidated && !this.openTrade.alertsSent.includes('TREND_INVALIDATION')) {
          this.openTrade.alertsSent.push('TREND_INVALIDATION');
          this.persist();
          await this.notifier.sendMessage(
            `⚠️ EXIT — 5m candle closed against trend (${this.openTrade.rawSymbol} close ₹${candle.close.toFixed(2)}, VWAP ₹${snap.vwap.toFixed(2)}, EMA20 ₹${snap.ema20.toFixed(2)})`,
          );
        }
      }
    }
  }

  async handleTick(tick: Tick): Promise<void> {
    await this.checkIntradayCutoff(tick.timestamp);

    const activeSym = this.openTrade?.symbol ?? this.pendingSetup?.symbol ?? this.watchedSymbol?.fyersSymbol;
    if (activeSym && tick.symbol === activeSym) {
      this.lastLtp = tick.ltp;
      const bucketStart = Math.floor(tick.timestamp / 300_000) * 300_000;
      if (!this.formingCandle5m || bucketStart > this.formingCandle5m.timestamp) {
        this.formingCandle5m = {
          timestamp: bucketStart,
          open: tick.ltp,
          high: tick.ltp,
          low: tick.ltp,
          close: tick.ltp,
          volume: 1,
        };
      } else {
        this.formingCandle5m.high = Math.max(this.formingCandle5m.high, tick.ltp);
        this.formingCandle5m.low = Math.min(this.formingCandle5m.low, tick.ltp);
        this.formingCandle5m.close = tick.ltp;
        this.formingCandle5m.volume += 1;
      }
      this.emitUpdate();
    }

    if (this.state !== 'IN_TRADE' || !this.openTrade || tick.symbol !== this.openTrade.symbol) {
      return;
    }

    const trade = this.openTrade;
    const isLong = trade.direction === 'LONG';

    // Check active BLOCK news during trade
    const newsStatus = this.newsShield.evaluate(trade.symbol, tick.timestamp);
    if (
      newsStatus.severity === 'BLOCK' &&
      newsStatus.source === 'RSS_FEED' &&
      !trade.alertsSent.includes(`NEWS_BLOCK_${newsStatus.reason}`)
    ) {
      trade.alertsSent.push(`NEWS_BLOCK_${newsStatus.reason}`);
      this.persist();
      await this.notifier.sendMessage(`🚨 NEWS SHOCK (${trade.rawSymbol}): ${newsStatus.reason}`);
    }

    // 1. Hard Stop-Loss check
    const slBreached = isLong
      ? tick.ltp <= trade.currentStopLoss
      : tick.ltp >= trade.currentStopLoss;

    if (slBreached) {
      if (!trade.alertsSent.includes('HARD_SL')) {
        trade.alertsSent.push('HARD_SL');
        this.persist();
        await this.notifier.sendMessage(
          `🛑 EXIT NOW — Hard SL breached on ${trade.rawSymbol} @ ₹${tick.ltp.toFixed(2)} (SL ₹${trade.currentStopLoss.toFixed(2)})`,
        );
      }
      if (trade.mode === 'PAPER') {
        await this.exitTrade(tick.ltp, trade.breakevenMoved ? 'BREAKEVEN_SL_HIT' : 'HARD_SL_HIT');
      }
      return;
    }

    // 2. 1:1 Fee-Adjusted Breakeven Trail check
    const trailHit = isLong ? tick.ltp >= trade.trailLevel : tick.ltp <= trade.trailLevel;
    if (!trade.breakevenMoved && trailHit) {
      trade.breakevenMoved = true;
      const estFees = calculateFyersIntradayFees(
        trade.entryPrice,
        trade.entryPrice,
        trade.qty,
        trade.direction,
      ).totalCharges;
      const feeBuffer = Math.ceil((estFees / trade.qty) * 100) / 100;
      trade.currentStopLoss = isLong
        ? Number((trade.entryPrice + feeBuffer).toFixed(2))
        : Number((trade.entryPrice - feeBuffer).toFixed(2));
      trade.alertsSent.push('BREAKEVEN_TRAIL');
      this.persist();
      await this.notifier.sendMessage(
        `🛡️ MOVE BROKER SL TO BREAKEVEN: ${trade.rawSymbol} reached 1:1 (₹${tick.ltp.toFixed(2)}). Virtual SL shifted to ₹${trade.currentStopLoss.toFixed(2)} (fee-adjusted).`,
      );
    }

    // 2.5. 1:1.5 Profit-Lock Trail check (+0.5R lock)
    const riskDist = Math.abs(trade.entryPrice - trade.initialStopLoss);
    const lockTrigger = isLong
      ? trade.entryPrice + riskDist * 1.5
      : trade.entryPrice - riskDist * 1.5;
    const lockHit = isLong ? tick.ltp >= lockTrigger : tick.ltp <= lockTrigger;
    if (riskDist > 0 && lockHit && !trade.alertsSent.includes('TRAIL_LOCK_1_5')) {
      const lockedSl = isLong
        ? Number((trade.entryPrice + riskDist * 0.5).toFixed(2))
        : Number((trade.entryPrice - riskDist * 0.5).toFixed(2));
      const improvesSl = isLong
        ? lockedSl > trade.currentStopLoss
        : lockedSl < trade.currentStopLoss;
      if (improvesSl) {
        trade.currentStopLoss = lockedSl;
        trade.alertsSent.push('TRAIL_LOCK_1_5');
        this.persist();
        await this.notifier.sendMessage(
          `🔒 LOCK +0.5R PROFIT: ${trade.rawSymbol} reached 1:1.5 (₹${tick.ltp.toFixed(2)}). Virtual SL trailed to ₹${trade.currentStopLoss.toFixed(2)}.`,
        );
      }
    }

    // 3. 1:2 Target check
    const targetHit = isLong ? tick.ltp >= trade.targetPrice : tick.ltp <= trade.targetPrice;
    if (targetHit) {
      if (!trade.alertsSent.includes('TARGET_1_2')) {
        trade.alertsSent.push('TARGET_1_2');
        this.persist();
        await this.notifier.sendMessage(
          `🎯 BOOK PROFIT — 1:2 Target reached on ${trade.rawSymbol} @ ₹${tick.ltp.toFixed(2)} (Target ₹${trade.targetPrice.toFixed(2)})`,
        );
      }
      if (trade.mode === 'PAPER') {
        await this.exitTrade(tick.ltp, 'TARGET_1_2_HIT');
      }
    }
  }

  /**
   * Scans a list of symbols using 5m historical candles and ranks active/near setups by Confluence Score.
   */
  async scanWatchlist(rawSymbols?: string[]): Promise<string> {
    const defaults =
      this.config.MARKET === 'US'
        ? ['SPY', 'QQQ', 'AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMD', 'META']
        : ['NIFTY', 'BANKNIFTY', 'SBIN', 'RELIANCE', 'HDFCBANK', 'ICICIBANK', 'INFY', 'TCS'];
    const targets = rawSymbols && rawSymbols.length > 0 ? rawSymbols.slice(0, 10) : defaults;

    const results: Array<{
      label: string;
      status: string;
      score: number;
      detail: string;
    }> = [];

    for (const raw of targets) {
      try {
        const resolved = resolveSymbol(raw);
        const candles = await this.broker.getHistorical5mCandles(resolved.fyersSymbol, 100);
        if (candles.length < MIN_CANDLES_FOR_INDICATORS) {
          results.push({ label: resolved.rawInput, status: 'WARMUP', score: 0, detail: `${candles.length} bars` });
          continue;
        }
        const newsStatus = this.newsShield.evaluate(resolved.fyersSymbol, this.nowFn());
        const evalRes = evaluateEntrySetup(
          resolved.fyersSymbol,
          resolved.rawInput,
          candles,
          newsStatus,
          {
            totalCapital: this.config.TOTAL_CAPITAL,
            maxRiskPerTrade: this.config.MAX_RISK_PER_TRADE,
            minRiskReward: this.config.MIN_RISK_REWARD,
          },
          resolved.isOption,
          Boolean(resolved.isIndexSpot),
        );

        if (evalRes.setup) {
          const dir = evalRes.setup.direction === 'LONG' ? 'CALL' : 'PUT';
          const grade = evalRes.setup.confluence?.grade ?? 'B';
          const score = evalRes.setup.confluence?.score ?? 60;
          results.push({
            label: resolved.rawInput,
            status: `✅ ${dir} (${grade} ${score}/100)`,
            score,
            detail: `@ ${evalRes.setup.entryPrice.toFixed(2)} | Vol ${evalRes.setup.indicators.volumeRatio.toFixed(1)}x`,
          });
        } else if (evalRes.indicators) {
          const ind = evalRes.indicators;
          const last = candles[candles.length - 1];
          const bias = last.close > ind.ema20 && ind.ema20 > ind.ema50 ? 'Bullish' : last.close < ind.ema20 && ind.ema20 < ind.ema50 ? 'Bearish' : 'Neutral';
          results.push({
            label: resolved.rawInput,
            status: `⏳ ${bias}`,
            score: bias === 'Neutral' ? 10 : 30,
            detail: `RSI ${ind.rsi14.toFixed(1)} | Vol ${ind.volumeRatio.toFixed(1)}x`,
          });
        }
      } catch (err) {
        results.push({
          label: raw.toUpperCase(),
          status: 'ERR',
          score: -1,
          detail: err instanceof Error ? err.message.slice(0, 40) : 'Failed',
        });
      }
    }

    results.sort((a, b) => b.score - a.score);
    const lines = [
      `🔎 *WATCHLIST SCAN (${this.config.MARKET})*`,
      ...results.map((r) => `• *${r.label}*: ${r.status} (${r.detail})`),
      '',
      'Use `/watch <SYMBOL>` to monitor the top candidate.',
    ];
    return lines.join('\n');
  }

  private classifySetupRisk(
    setup: TradeSetup,
    newsStatus: { severity: string; reason: string },
  ): { level: 'LOW' | 'MEDIUM' | 'HIGH'; reasons: string[] } {
    const reasons: string[] = [];
    let highFlags = 0;
    let medFlags = 0;

    const score = setup.confluence?.score ?? 65;
    if (score < 65) {
      highFlags++;
      reasons.push(`Moderate confluence (${score}/100)`);
    } else if (score < 85) {
      medFlags++;
    }

    if (newsStatus.severity === 'CAUTION') {
      highFlags++;
      reasons.push('News CAUTION');
    }

    if (setup.optionSuggestion?.isExpiryDay) {
      highFlags++;
      reasons.push('0-DTE expiry volatility');
    }
    if (setup.optionSuggestion?.oiBiasWarning) {
      highFlags++;
      reasons.push(setup.optionSuggestion.oiBiasWarning);
    }
    if (
      setup.optionSuggestion?.requiredCapital !== undefined &&
      setup.optionSuggestion.requiredCapital > this.config.TOTAL_CAPITAL
    ) {
      medFlags++;
      reasons.push(`Lot capital ₹${setup.optionSuggestion.requiredCapital.toFixed(0)} > ₹${this.config.TOTAL_CAPITAL}`);
    }
    if (setup.riskAmount > this.config.MAX_RISK_PER_TRADE * 3) {
      highFlags++;
      reasons.push(`High ₹ risk (₹${setup.riskAmount.toFixed(0)})`);
    } else if (setup.riskAmount > this.config.MAX_RISK_PER_TRADE) {
      medFlags++;
    }

    if (highFlags > 0) {
      return { level: 'HIGH', reasons };
    }
    if (medFlags > 0) {
      return {
        level: 'MEDIUM',
        reasons: reasons.length > 0 ? reasons : ['Standard intraday volatility'],
      };
    }
    return { level: 'LOW', reasons: ['Strong A+ confluence & clean risk'] };
  }

  private async getNiftyBroadTrend(): Promise<'BULLISH' | 'BEARISH' | 'NEUTRAL'> {
    if (this.broker.name === 'MOCK_REPLAY') return 'NEUTRAL';
    const now = this.nowFn();
    if (this.niftyTrendCache && now - this.niftyTrendCache.fetchedAt < 180_000) {
      return this.niftyTrendCache.trend;
    }

    try {
      const niftyCandles = await this.broker.getHistorical5mCandles('NSE:NIFTY50-INDEX', 40);
      if (niftyCandles.length < 20) {
        return 'NEUTRAL';
      }
      const closes = niftyCandles.map((c) => c.close);
      const ema20 = calculateLatestEma(closes, 20);
      const lastClose = closes[closes.length - 1];
      const trend: 'BULLISH' | 'BEARISH' = lastClose >= ema20 ? 'BULLISH' : 'BEARISH';
      this.niftyTrendCache = { fetchedAt: now, trend };
      return trend;
    } catch {
      return 'NEUTRAL';
    }
  }

  async checkIntradayCutoff(nowMs: number = this.nowFn()): Promise<void> {
    if (this.config.MARKET !== 'NSE') return;
    if (this.state !== 'IN_TRADE' || !this.openTrade) return;
    if (!isAtOrAfterIstTime(nowMs, this.config.INTRADAY_CUTOFF_IST)) return;

    if (!this.openTrade.alertsSent.includes('INTRADAY_CUTOFF')) {
      this.openTrade.alertsSent.push('INTRADAY_CUTOFF');
      this.persist();
      await this.notifier.sendMessage(
        `⏰ EXIT NOW — ${this.config.INTRADAY_CUTOFF_IST} IST intraday cutoff reached for ${this.openTrade.rawSymbol}!`,
      );
    }
  }
}

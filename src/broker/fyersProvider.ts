import { fyersModel, fyersDataSocket } from 'fyers-api-v3';
import type { Candle, OptionSuggestion, Tick, TradeDirection } from '../types/index.js';
import type { MarketDataHandlers, MarketDataProvider } from './types.js';
import { suggestOptionStrike } from './symbolMapper.js';
import { analyzeOptionChain, type OptionChainItem } from './optionAnalytics.js';
import { getIstDateString, getIstTimeParts } from '../utils/time.js';

const TOKEN_EXPIRED_CODES = new Set([-8, -15, -16, -17]);

interface CandleBuilder {
  bucketStart: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface FyersProviderConfig {
  appId: string;
  accessToken: string;
  redirectUri?: string;
}

/**
 * Read-only FYERS API v3 Market Data Adapter.
 * Uses ONLY historical data and Data Socket WebSocket. Never places orders.
 */
export class FyersProvider implements MarketDataProvider {
  readonly name = 'FYERS_V3';
  private readonly fyers: InstanceType<typeof fyersModel>;
  private socket: ReturnType<typeof fyersDataSocket.getInstance> | null = null;
  private activeSymbols: string[] = [];
  private handlers: MarketDataHandlers | null = null;
  private isDisconnecting = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private readonly builders1m = new Map<string, CandleBuilder>();
  private readonly builders5m = new Map<string, CandleBuilder>();
  private tokenAlertSentToday = '';
  private lastSocketErrorMsg = '';
  private lastSocketErrorAt = 0;

  constructor(private readonly cfg: FyersProviderConfig) {
    this.fyers = new fyersModel();
    this.fyers.setAppId(cfg.appId);
    this.fyers.setAccessToken(cfg.accessToken);
    if (cfg.redirectUri) {
      this.fyers.setRedirectUrl(cfg.redirectUri);
    }
  }

  /**
   * Updates the FYERS access token in place and reconnects any active socket subscription.
   */
  async updateAccessToken(newToken: string): Promise<void> {
    this.cfg.accessToken = newToken;
    this.fyers.setAccessToken(newToken);
    this.tokenAlertSentToday = '';

    if (this.activeSymbols.length > 0 && this.handlers) {
      const symbols = [...this.activeSymbols];
      const handlers = this.handlers;
      await this.unsubscribeAll();
      await this.subscribe(symbols, handlers);
    }
  }

  private checkAuthError(response: { code?: number; message?: string } | null | undefined): void {
    if (!response || typeof response.code !== 'number') return;
    if (!TOKEN_EXPIRED_CODES.has(response.code)) return;

    const now = Date.now();
    const today = getIstDateString(now);
    const { hour, minute } = getIstTimeParts(now);
    const after630Am = hour > 6 || (hour === 6 && minute >= 30);

    if (after630Am && this.tokenAlertSentToday !== today) {
      this.tokenAlertSentToday = today;
      void this.handlers?.onAuthError?.(
        response.code,
        `FYERS access token expired or invalid (code ${response.code}: ${response.message ?? 'Auth error'}). Send /auth in Telegram (or run "npm run fyers:auth") to refresh your token.`,
      );
    }
  }

  async getHistorical5mCandles(symbol: string, count = 100): Promise<Candle[]> {
    return this.getHistoricalCandles(symbol, 5, count);
  }

  async getHistoricalCandles(
    symbol: string,
    timeframeMinutes: number,
    count = 120,
  ): Promise<Candle[]> {
    const resolutionMap: Record<number, string> = {
      1: '1',
      5: '5',
      10: '10',
      15: '15',
      30: '30',
      60: '60',
    };
    const resolution = resolutionMap[timeframeMinutes] ?? '5';
    const lookbackDays =
      timeframeMinutes >= 60 ? 20 : timeframeMinutes >= 15 ? 10 : timeframeMinutes === 1 ? 2 : 5;
    const nowSec = Math.floor(Date.now() / 1000);
    const fromSec = nowSec - lookbackDays * 24 * 60 * 60;

    let response: {
      s?: string;
      code?: number;
      message?: string;
      candles?: Array<[number, number, number, number, number, number]>;
    };

    try {
      response = (await this.fyers.getHistory({
        symbol,
        resolution,
        date_format: '0',
        range_from: String(fromSec),
        range_to: String(nowSec),
        cont_flag: '1',
      })) as typeof response;
    } catch (err: unknown) {
      const errObj = typeof err === 'object' && err !== null ? (err as { code?: number; message?: string }) : undefined;
      this.checkAuthError(errObj);
      const msg = errObj?.message ?? (err instanceof Error ? err.message : JSON.stringify(err));
      throw new Error(`FYERS getHistory failed for ${symbol}: ${msg}`);
    }

    if (response?.s !== 'ok' || !Array.isArray(response.candles)) {
      this.checkAuthError(response);
      throw new Error(
        `FYERS getHistory failed for ${symbol}: ${response?.message ?? JSON.stringify(response)}`,
      );
    }

    const dedup = new Map<number, Candle>();
    for (const [tsSec, open, high, low, close, volume] of response.candles) {
      dedup.set(tsSec, {
        timestamp: tsSec * 1000,
        open,
        high,
        low,
        close,
        volume,
      });
    }

    const candles = Array.from(dedup.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, c]) => c);

    return candles.slice(-count);
  }

  async subscribe(symbols: string[], handlers: MarketDataHandlers): Promise<void> {
    await this.unsubscribeAll();

    this.activeSymbols = [...new Set(symbols)];
    this.handlers = handlers;
    this.isDisconnecting = false;

    if (this.activeSymbols.length === 0) return;
    this.connectSocket();
  }

  private connectSocket(): void {
    if (this.isDisconnecting || this.activeSymbols.length === 0) return;

    const authString = `${this.cfg.appId}:${this.cfg.accessToken}`;
    const socket = fyersDataSocket.getInstance(authString);
    if (this.socket === socket) {
      socket.connect();
      return;
    }
    this.socket = socket;

    socket.on('connect', () => {
      socket.subscribe(this.activeSymbols);
      socket.mode(socket.FullMode);
    });

    socket.on('message', (msg: Record<string, unknown>) => {
      if (typeof msg.code === 'number' && TOKEN_EXPIRED_CODES.has(msg.code)) {
        this.checkAuthError({ code: msg.code, message: String(msg.message ?? '') });
        return;
      }

      const symbol = typeof msg.symbol === 'string' ? msg.symbol : undefined;
      const ltp = typeof msg.ltp === 'number' ? msg.ltp : undefined;
      if (!symbol || ltp === undefined) return;

      const ts =
        typeof msg.exch_feed_time === 'number'
          ? msg.exch_feed_time * 1000
          : Date.now();
      const volume = typeof msg.vol_traded_today === 'number' ? msg.vol_traded_today : undefined;

      const tick: Tick = { symbol, ltp, timestamp: ts, volume };
      void this.handlers?.onTick(tick);

      this.updateBarBuilder(this.builders1m, symbol, ltp, ts, 60_000, (closed) => {
        void this.handlers?.onCandle1mClosed?.(symbol, closed);
      });
      this.updateBarBuilder(this.builders5m, symbol, ltp, ts, 300_000, (closed) => {
        void this.handlers?.onCandle5mClosed?.(symbol, closed);
      });
    });

    socket.on('error', (err: unknown) => {
      const errObj =
        typeof err === 'object' && err !== null
          ? (err as { code?: number; message?: string })
          : undefined;
      this.checkAuthError(errObj);

      const formatted =
        err instanceof Error
          ? err.message
          : errObj?.message
            ? `${errObj.message}${errObj.code !== undefined ? ` (code ${errObj.code})` : ''}`
            : JSON.stringify(err);

      console.error('FYERS socket error:', formatted);
      const now = Date.now();
      if (formatted !== this.lastSocketErrorMsg || now - this.lastSocketErrorAt > 5 * 60_000) {
        this.lastSocketErrorMsg = formatted;
        this.lastSocketErrorAt = now;
        void this.handlers?.onError?.(new Error(formatted));
      }
    });

    socket.on('close', () => {
      if (!this.isDisconnecting && this.activeSymbols.length > 0) {
        this.scheduleReconnect();
      }
    });

    socket.connect();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.connectSocket();
    }, 3000);
  }

  private updateBarBuilder(
    map: Map<string, CandleBuilder>,
    symbol: string,
    ltp: number,
    timestampMs: number,
    intervalMs: number,
    onClosed: (candle: Candle) => void,
  ): void {
    const bucketStart = Math.floor(timestampMs / intervalMs) * intervalMs;
    const existing = map.get(symbol);

    if (!existing) {
      map.set(symbol, {
        bucketStart,
        open: ltp,
        high: ltp,
        low: ltp,
        close: ltp,
        volume: 1,
      });
      return;
    }

    if (bucketStart > existing.bucketStart) {
      onClosed({
        timestamp: existing.bucketStart,
        open: existing.open,
        high: existing.high,
        low: existing.low,
        close: existing.close,
        volume: existing.volume,
      });
      map.set(symbol, {
        bucketStart,
        open: ltp,
        high: ltp,
        low: ltp,
        close: ltp,
        volume: 1,
      });
      return;
    }

    existing.high = Math.max(existing.high, ltp);
    existing.low = Math.min(existing.low, ltp);
    existing.close = ltp;
    existing.volume += 1;
  }

  async unsubscribeAll(): Promise<void> {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.builders1m.clear();
    this.builders5m.clear();

    if (this.socket && this.activeSymbols.length > 0) {
      try {
        this.socket.unsubscribe(this.activeSymbols);
        this.socket.close();
      } catch {
        // ignore close errors
      }
    }
    this.socket = null;
    this.activeSymbols = [];
  }

  async disconnect(): Promise<void> {
    this.isDisconnecting = true;
    await this.unsubscribeAll();
  }

  async getOptionChainSuggestion(
    spotSymbol: string,
    rawIndex: string,
    spotPrice: number,
    direction: TradeDirection,
  ): Promise<OptionSuggestion | null> {
    const fallback = suggestOptionStrike(rawIndex, spotPrice, direction);
    try {
      const json = await this.fyers.getOptionChain({
        symbol: spotSymbol,
        strikecount: 5,
        timestamp: '',
      });

      const chain = json?.data?.optionsChain as OptionChainItem[] | undefined;
      if (json?.s !== 'ok' || !Array.isArray(chain) || chain.length === 0) {
        this.checkAuthError(json);
        console.warn('FYERS getOptionChain returned empty/non-ok:', json?.message ?? json?.s);
        return fallback;
      }

      return analyzeOptionChain(chain, spotPrice, direction, fallback, Date.now(), {
        expiryDate: json.data?.expiryData?.[0]?.date,
        indiaVix: json.data?.indiavixData?.ltp,
      });
    } catch (err) {
      console.warn('FYERS getOptionChain failed:', err);
      return fallback;
    }
  }
}

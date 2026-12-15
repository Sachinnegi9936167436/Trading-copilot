import { fyersModel, fyersDataSocket } from 'fyers-api-v3';
import type { Candle, OptionSuggestion, Tick, TradeDirection } from '../types/index.js';
import type { MarketDataHandlers, MarketDataProvider } from './types.js';
import { suggestOptionStrike } from './symbolMapper.js';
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
    const nowSec = Math.floor(Date.now() / 1000);
    // Fetch last 5 trading days to ensure >= 50-100 5m candles even across weekends/holidays
    const fromSec = nowSec - 5 * 24 * 60 * 60;

    let response: {
      s?: string;
      code?: number;
      message?: string;
      candles?: Array<[number, number, number, number, number, number]>;
    };

    try {
      response = (await this.fyers.getHistory({
        symbol,
        resolution: '5',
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
      const e = err instanceof Error ? err : new Error(String(err));
      void this.handlers?.onError?.(e);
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
      const url = `https://api-t1.fyers.in/data/optionchain-v3?symbol=${encodeURIComponent(spotSymbol)}&strikecount=2`;
      const res = await fetch(url, {
        headers: {
          Authorization: `${this.cfg.appId}:${this.cfg.accessToken}`,
        },
      });
      if (!res.ok) return fallback;

      const json = (await res.json()) as {
        s?: string;
        data?: {
          optionsChain?: Array<{
            symbol?: string;
            strike_price?: number;
            option_type?: 'CE' | 'PE';
            ltp?: number;
          }>;
        };
      };

      const chain = json?.data?.optionsChain;
      if (json?.s !== 'ok' || !Array.isArray(chain) || chain.length === 0) {
        return fallback;
      }

      const targetType = fallback.optionType;
      const matches = chain.filter(
        (item) => item.option_type === targetType && typeof item.strike_price === 'number',
      );
      if (matches.length === 0) return fallback;

      matches.sort(
        (a, b) =>
          Math.abs((a.strike_price ?? 0) - spotPrice) -
          Math.abs((b.strike_price ?? 0) - spotPrice),
      );
      const best = matches[0];
      return {
        contractSymbol: best.symbol ?? fallback.contractSymbol,
        strike: best.strike_price ?? fallback.strike,
        optionType: targetType,
        premiumLtp: typeof best.ltp === 'number' ? best.ltp : undefined,
        lotSize: fallback.lotSize,
        itmAlternative: fallback.itmAlternative,
      };
    } catch {
      return fallback;
    }
  }
}

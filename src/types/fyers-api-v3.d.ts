declare module 'fyers-api-v3' {
  export class fyersModel {
    setAppId(appId: string): void;
    setAccessToken(token: string): void;
    setRedirectUrl(url: string): void;
    generateAuthCode(): string;
    generate_access_token(params: {
      client_id: string;
      secret_key: string;
      auth_code: string;
    }): Promise<{ s?: string; code?: number; message?: string; access_token?: string }>;
    getHistory(params: {
      symbol: string;
      resolution: string;
      date_format: string;
      range_from: string;
      range_to: string;
      cont_flag: string;
    }): Promise<{
      s?: string;
      code?: number;
      message?: string;
      candles?: Array<[number, number, number, number, number, number]>;
    }>;
    getOptionChain(params: {
      symbol: string;
      strikecount: number;
      timestamp?: string;
    }): Promise<{
      s?: string;
      code?: number;
      message?: string;
      data?: {
        optionsChain?: Array<Record<string, unknown>>;
        expiryData?: Array<{ date?: string }>;
        indiavixData?: { ltp?: number };
      };
    }>;
  }

  export interface FyersDataSocketInstance {
    FullMode: unknown;
    LiteMode: unknown;
    connect(): void;
    close(): void;
    subscribe(symbols: string[]): void;
    unsubscribe(symbols: string[]): void;
    mode(mode: unknown): void;
    on(event: 'connect', cb: () => void): void;
    on(event: 'message', cb: (msg: Record<string, unknown>) => void): void;
    on(event: 'error', cb: (err: unknown) => void): void;
    on(event: 'close', cb: () => void): void;
  }

  export const fyersDataSocket: {
    getInstance(authString: string, logPath?: string): FyersDataSocketInstance;
  };
}

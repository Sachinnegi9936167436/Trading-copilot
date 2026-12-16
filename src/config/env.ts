import { z } from 'zod';
import dotenv from 'dotenv';
import path from 'node:path';

dotenv.config();

const EnvSchema = z.object({
  MARKET: z.enum(['NSE', 'US']).default('NSE'),
  TRADING_MODE: z.enum(['PAPER', 'LIVE_ASSIST']).default('PAPER'),
  TOTAL_CAPITAL: z.coerce.number().positive().default(10000),
  MAX_RISK_PER_TRADE: z.coerce.number().positive().default(50),
  MAX_DAILY_LOSS: z.coerce.number().positive().default(100),
  MAX_TRADES_PER_DAY: z.coerce.number().int().nonnegative().default(0),
  MIN_RISK_REWARD: z.coerce.number().positive().default(2),
  INTRADAY_CUTOFF_IST: z
    .string()
    .regex(/^\d{2}:\d{2}$/, 'Must be HH:MM in 24h IST format')
    .default('15:10'),

  FYERS_APP_ID: z.string().default(''),
  FYERS_SECRET_KEY: z.string().default(''),
  FYERS_REDIRECT_URI: z.string().default('http://127.0.0.1:3000/callback'),
  FYERS_ACCESS_TOKEN: z.string().default(''),

  TELEGRAM_BOT_TOKEN: z.string().default(''),
  TELEGRAM_CHAT_ID: z.string().default(''),

  SQLITE_DB_PATH: z.string().default(path.resolve(process.cwd(), 'data/copilot.db')),
  MONGODB_URI: z.string().default(''),
  MONGODB_DB_NAME: z.string().default(''),
  DASHBOARD_HOST: z.string().default('0.0.0.0'),
  DASHBOARD_PORT: z.coerce.number().int().positive().default(3001),
});

export type AppConfig = z.infer<typeof EnvSchema>;

export function loadConfig(overrides: Partial<Record<string, string>> = {}): AppConfig {
  const parsed = EnvSchema.safeParse({
    DASHBOARD_PORT: process.env.DASHBOARD_PORT ?? process.env.PORT,
    ...process.env,
    ...overrides,
  });

  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  return parsed.data;
}

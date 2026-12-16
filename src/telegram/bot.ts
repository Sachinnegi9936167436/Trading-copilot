import { Bot, InlineKeyboard } from 'grammy';
import { formatDirectionLabel, type TradeSetup } from '../types/index.js';
import type { Notifier, TradingStateMachine } from '../engine/stateMachine.js';

export function formatSetupCardText(setup: TradeSetup): string {
  const { indicators, estimatedCharges, optionSuggestion } = setup;
  const dirLabel = optionSuggestion
    ? `BUY ${optionSuggestion.optionType}`
    : formatDirectionLabel(setup.direction);
  const lines = [
    `📊 *SETUP ALERT — ${setup.rawSymbol}* (${setup.symbol})`,
    `Signal: *${dirLabel}*`,
    `Entry: \`₹${setup.entryPrice.toFixed(2)}\``,
    `Stop-Loss: \`₹${setup.stopLoss.toFixed(2)}\``,
    `1:1 Trail Level: \`₹${setup.trailLevel.toFixed(2)}\``,
    `1:2 Target: \`₹${setup.targetPrice.toFixed(2)}\``,
  ];

  if (optionSuggestion) {
    lines.push(
      `🎯 *Option (${optionSuggestion.selectedMode ?? 'ATM'})*: \`${optionSuggestion.contractSymbol}\`${optionSuggestion.premiumLtp !== undefined ? ` (LTP: ₹${optionSuggestion.premiumLtp.toFixed(2)})` : ''}`,
      `Qty: \`${setup.qty}\` (1 Lot)${optionSuggestion.requiredCapital !== undefined ? ` | Capital: \`₹${optionSuggestion.requiredCapital.toFixed(0)}\`` : ''} | Risk: \`₹${setup.riskAmount.toFixed(0)}\` | Reward: \`₹${setup.rewardAmount.toFixed(0)}\``,
      `Est. FYERS Charges: \`₹${estimatedCharges.totalCharges.toFixed(2)}\` | ITM Alt: \`${optionSuggestion.itmAlternative}\``,
    );
    if (optionSuggestion.pcr !== undefined || optionSuggestion.callWallStrike !== undefined) {
      const oichTag = optionSuggestion.oichBias ? ` | OICH \`${optionSuggestion.oichBias}\`` : '';
      const ivTag = optionSuggestion.iv !== undefined ? ` | IV \`${optionSuggestion.iv}%\`` : '';
      const expTag = optionSuggestion.isExpiryDay ? ' | *0-DTE EXPIRY*' : '';
      lines.push(
        `OI Chain: PCR \`${optionSuggestion.pcr ?? '—'}\`${oichTag}${ivTag} | Put Wall \`${optionSuggestion.putWallStrike ?? '—'}\` | Call Wall \`${optionSuggestion.callWallStrike ?? '—'}\`${expTag}`,
      );
    }
    if (optionSuggestion.oiBiasWarning) {
      lines.push(`⚠️ *OI Caution*: ${optionSuggestion.oiBiasWarning}`);
    }
  } else {
    lines.push(
      `Qty: \`${setup.qty}\` (Risk: ₹${setup.riskAmount.toFixed(2)} | Reward: ₹${setup.rewardAmount.toFixed(2)})`,
      `Est. FYERS Charges: \`₹${estimatedCharges.totalCharges.toFixed(2)}\``,
    );
  }

  lines.push(
    `Indicators: VWAP \`${indicators.vwap.toFixed(2)}\` | EMA20 \`${indicators.ema20.toFixed(2)}\` | EMA50 \`${indicators.ema50.toFixed(2)}\` | RSI \`${indicators.rsi14.toFixed(1)}\` | Vol \`${indicators.volumeRatio.toFixed(2)}x\``,
  );

  if (setup.confluence) {
    const patternStr =
      setup.confluence.patterns.length > 0 ? setup.confluence.patterns.join(', ') : 'Momentum Close';
    lines.push(
      `Confluence: *${setup.confluence.grade}* (\`${setup.confluence.score}/100\`) | Pattern: \`${patternStr}\``,
    );
  }

  if (setup.riskLevel) {
    const icon = setup.riskLevel === 'LOW' ? '🟢' : setup.riskLevel === 'MEDIUM' ? '🟡' : '🔴';
    const note =
      setup.riskReasons && setup.riskReasons.length > 0
        ? ` (${setup.riskReasons.join('; ')})`
        : '';
    lines.push(`${icon} *Risk Level*: *${setup.riskLevel}*${note}`);
  }

  return lines.join('\n');
}

export interface AuthCommandHandler {
  getAuthUrl(): string;
  submitAuthCode(rawInput: string): Promise<string>;
}

export class TelegramCopilotBot implements Notifier {
  private readonly bot: Bot;
  private machine: TradingStateMachine | null = null;
  private authHandler: AuthCommandHandler | null = null;

  constructor(
    botToken: string,
    private readonly allowedChatId: string,
  ) {
    this.bot = new Bot(botToken);
    this.registerHandlers();
  }

  attachStateMachine(machine: TradingStateMachine): void {
    this.machine = machine;
  }

  attachAuthHandler(handler: AuthCommandHandler): void {
    this.authHandler = handler;
  }

  private isAuthorized(chatId: number | undefined): boolean {
    return chatId !== undefined && String(chatId) === String(this.allowedChatId);
  }

  private registerHandlers(): void {
    this.bot.use(async (ctx, next) => {
      const chatId = ctx.chat?.id ?? ctx.callbackQuery?.message?.chat.id;
      if (!this.isAuthorized(chatId)) {
        return; // Silently ignore unauthorized chat IDs
      }
      await next();
    });

    this.bot.command('start', async (ctx) => {
      await ctx.reply(
        [
          '🤖 *FYERS Single-Focus Intraday Co-Pilot*',
          'Read-only decision support & trade management.',
          '',
          'Commands:',
          '`/watch <SYMBOL>` — Watch 1 symbol (e.g. `/watch SBIN` or `/watch NIFTY 25900 CE`)',
          '`/scan [SYMBOLS]` — Scan watchlist & rank setups by Confluence Score',
          '`/status` — Current engine state, symbol, and open trade',
          '`/entered <PRICE>` — Confirm manual entry fill',
          '`/move_sl <PRICE>` — Update virtual SL',
          '`/exited <PRICE>` — Log manual exit & compute FYERS Net P&L',
          '`/cancel` — Stop watching and return to IDLE',
          '`/today` — Daily Gross P&L, FYERS charges, and Net P&L',
          '`/auth [URL_OR_CODE]` — Refresh daily FYERS access token',
        ].join('\n'),
        { parse_mode: 'Markdown' },
      );
    });

    this.bot.command('auth', async (ctx) => {
      if (!this.authHandler) {
        await ctx.reply('FYERS auth is not configured (missing FYERS_APP_ID or FYERS_SECRET_KEY).');
        return;
      }

      const rawInput = ctx.match?.trim();
      if (!rawInput) {
        const url = this.authHandler.getAuthUrl();
        await ctx.reply(
          [
            '🔐 FYERS Daily Auth',
            '1. Open this link and log in:',
            url,
            '',
            '2. Copy the redirected URL (or auth_code) and reply:',
            '/auth <paste_url_or_code>',
          ].join('\n'),
        );
        return;
      }

      try {
        const msg = await this.authHandler.submitAuthCode(rawInput);
        await ctx.reply(msg);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await ctx.reply(`❌ FYERS auth failed: ${msg}`);
      }
    });

    this.bot.command('scan', async (ctx) => {
      if (!this.machine) return;
      const arg = ctx.match?.trim();
      const symbols = arg ? arg.split(/[\s,]+/).filter(Boolean) : undefined;
      await ctx.reply('🔎 Scanning watchlist...');
      const report = await this.machine.scanWatchlist(symbols);
      await ctx.reply(report, { parse_mode: 'Markdown' });
    });

    this.bot.command('watch', async (ctx) => {
      if (!this.machine) return;
      const symbolArg = ctx.match?.trim();
      if (!symbolArg) {
        await ctx.reply('Usage: `/watch SBIN` or `/watch NIFTY 25900 CE`', { parse_mode: 'Markdown' });
        return;
      }
      const res = await this.machine.watch(symbolArg);
      await ctx.reply(res.message);
    });

    this.bot.command('status', async (ctx) => {
      if (!this.machine) return;
      const snap = this.machine.getSnapshot();
      const lines = [
        `State: *${snap.state}*`,
        `Date (IST): ${snap.tradingDateIst}`,
        `Watched: ${snap.watchedSymbol ? `${snap.watchedSymbol.rawInput} (${snap.watchedSymbol.fyersSymbol})` : 'None'}`,
      ];
      if (snap.pendingSetup) {
        lines.push(`Pending Setup: ${formatDirectionLabel(snap.pendingSetup.direction)} ${snap.pendingSetup.qty} @ ₹${snap.pendingSetup.entryPrice.toFixed(2)}`);
      }
      if (snap.openTrade) {
        const t = snap.openTrade;
        lines.push(
          `Open Trade: ${formatDirectionLabel(t.direction)} ${t.qty} ${t.rawSymbol} @ ₹${t.entryPrice.toFixed(2)} | SL ₹${t.currentStopLoss.toFixed(2)} | Target ₹${t.targetPrice.toFixed(2)}`,
        );
      }
      if (snap.lockoutReason) {
        lines.push(`Lockout: ${snap.lockoutReason}`);
      }
      await ctx.reply(lines.join('\n'), { parse_mode: 'Markdown' });
    });

    this.bot.command('entered', async (ctx) => {
      if (!this.machine) return;
      const priceStr = ctx.match?.trim();
      const price = priceStr ? Number(priceStr) : undefined;
      if (priceStr && (Number.isNaN(price) || (price ?? 0) <= 0)) {
        await ctx.reply('Usage: `/entered 802.50`', { parse_mode: 'Markdown' });
        return;
      }
      const res = await this.machine.enterTrade(price);
      await ctx.reply(res.message);
    });

    this.bot.command('move_sl', async (ctx) => {
      if (!this.machine) return;
      const price = Number(ctx.match?.trim());
      if (Number.isNaN(price) || price <= 0) {
        await ctx.reply('Usage: `/move_sl 802.50`', { parse_mode: 'Markdown' });
        return;
      }
      const res = await this.machine.moveStopLoss(price);
      await ctx.reply(res.message);
    });

    this.bot.command('exited', async (ctx) => {
      if (!this.machine) return;
      const price = Number(ctx.match?.trim());
      if (Number.isNaN(price) || price <= 0) {
        await ctx.reply('Usage: `/exited 810.00`', { parse_mode: 'Markdown' });
        return;
      }
      const res = await this.machine.exitTrade(price, 'MANUAL_EXIT');
      await ctx.reply(res.message);
    });

    this.bot.command('cancel', async (ctx) => {
      if (!this.machine) return;
      const res = await this.machine.cancel();
      await ctx.reply(res.message);
    });

    this.bot.command('today', async (ctx) => {
      if (!this.machine) return;
      const summary = this.machine.getDailySummary();
      const lines = [
        `📅 *Daily Summary (${summary.tradingDateIst})*`,
        `Trades: ${summary.tradesCount}`,
        `Gross P&L: ₹${summary.grossPnl.toFixed(2)}`,
        `FYERS Fees & Taxes: ₹${summary.totalCharges.toFixed(2)}`,
        `Net P&L: *₹${summary.netPnl.toFixed(2)}*`,
        `Locked Out: ${summary.isLockedOut ? 'YES' : 'NO'}`,
      ];
      await ctx.reply(lines.join('\n'), { parse_mode: 'Markdown' });
    });

    this.bot.callbackQuery('setup:enter', async (ctx) => {
      await ctx.answerCallbackQuery();
      if (!this.machine) return;
      const res = await this.machine.enterTrade();
      await ctx.reply(res.message);
    });

    this.bot.callbackQuery('setup:skip', async (ctx) => {
      await ctx.answerCallbackQuery();
      if (!this.machine) return;
      const res = await this.machine.skipSetup();
      await ctx.reply(res.message);
    });
  }

  async sendMessage(text: string): Promise<void> {
    await this.bot.api.sendMessage(this.allowedChatId, text);
  }

  async sendSetupCard(setup: TradeSetup): Promise<void> {
    const keyboard = new InlineKeyboard()
      .text('✅ I Entered', 'setup:enter')
      .text('❌ Skip', 'setup:skip');

    await this.bot.api.sendMessage(this.allowedChatId, formatSetupCardText(setup), {
      parse_mode: 'Markdown',
      reply_markup: keyboard,
    });
  }

  start(): void {
    void this.bot.start();
  }

  async stop(): Promise<void> {
    await this.bot.stop();
  }
}

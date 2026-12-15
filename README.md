# FYERS Single-Focus NSE Intraday Co-Pilot

A **read-only** decision-support and trade-management co-pilot for manual execution in your FYERS account, built in Node.js + TypeScript with Telegram alerts and SQLite persistence.

> **Guardrail:** This system **never** places, modifies, or cancels broker orders. It only reads market data and sends actionable alerts to your Telegram chat.

---

## Features

- **Four-State Single-Focus Engine (`IDLE` → `WATCHING` → `IN_TRADE` → `LOCKED_OUT`)** persisted in SQLite (`better-sqlite3`).
- **Monitors Only One Symbol at a Time** (`/watch SBIN` or `/watch NIFTY 25900 CE`).
- **Deterministic Technical Indicators**: Session VWAP (09:15 IST reset), EMA(20), EMA(50), Wilder's RSI(14), 5-bar Swing High/Low, and 20-bar Volume Ratio.
- **Strict Risk & Position Sizing**: ₹10,000 capital, ₹50 max risk per trade, ₹100 max daily loss, max 2 trades/day, minimum 1:2 R:R with swing resistance/support clearance, and 15:10 IST mandatory intraday cutoff.
- **FYERS Intraday Charges Calculator**: Computes brokerage, STT, NSE transaction charge, stamp duty, SEBI fee, and 18% GST for every trade.
- **Three-Layer News & Volatility Shield**:
  1. Macro Calendar (`data/macro-events.json`, `BLOCK` from -30m to +15m)
  2. BSE Corporate Announcements & RBI Press Releases RSS poller (60s)
  3. 1m Price-Shock Lockout (`> 2.5x` 20-bar avg range → 15m `BLOCK`)
- **Offline Replay Mode (`MockReplayProvider`)** with 3 scenarios: `trending_win`, `choppy_stopout`, and `news_shock_exit`.

---

## Setup

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure `.env`
```bash
cp .env.example .env
```
Fill in:
- `TRADING_MODE=PAPER` (default) or `LIVE_ASSIST`
- `FYERS_APP_ID`, `FYERS_SECRET_KEY`, `FYERS_REDIRECT_URI`
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`

### 3. Morning FYERS Auth (Daily after 6:30 AM IST)
```bash
npm run fyers:auth
```
Open the printed FYERS OAuth URL, log in, and paste the `auth_code` from the redirect URL. The script automatically updates `FYERS_ACCESS_TOKEN` in `.env`.

### 4. Run Tests & Offline Replay
```bash
npm test
npm run replay trending_win
npm run replay choppy_stopout
npm run replay news_shock_exit
```

### 5. Start Co-Pilot
```bash
npm run dev
```

---

## Telegram Commands

| Command | Description |
|---|---|
| `/start` | Show help and available commands |
| `/watch <SYMBOL>` | Watch 1 symbol (e.g. `/watch SBIN` or `/watch NIFTY 25900 CE`) |
| `/status` | View current state, watched symbol, and open trade |
| `/entered <PRICE>` | Confirm manual entry fill price |
| `/move_sl <PRICE>` | Manually adjust virtual stop-loss |
| `/exited <PRICE>` | Log manual exit and compute Net P&L after FYERS charges |
| `/cancel` | Stop watching and return to `IDLE` |
| `/today` | View daily Gross P&L, FYERS fees/taxes, and Net P&L |

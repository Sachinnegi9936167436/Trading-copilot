import type { FeeBreakdown, TradeDirection } from '../types/index.js';

export type FeePreset = 'FYERS';

const BROKERAGE_RATE = 0.0003; // 0.03%
const BROKERAGE_CAP = 20; // ₹20 max per executed order
const STT_SELL_RATE = 0.00025; // 0.025% on sell side
const NSE_TXN_RATE = 0.0000307; // 0.00307% on total turnover
const STAMP_DUTY_BUY_RATE = 0.00003; // 0.003% on buy side
const SEBI_TURNOVER_RATE = 0.000001; // 0.0001% on total turnover
const GST_RATE = 0.18; // 18% on (Brokerage + NSE txn + SEBI)

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Calculates NSE cash equity intraday round-trip charges using FYERS fee schedule.
 */
export function calculateFyersIntradayFees(
  entryPrice: number,
  exitPrice: number,
  qty: number,
  direction: TradeDirection = 'LONG',
  _preset: FeePreset = 'FYERS',
): FeeBreakdown {
  if (qty <= 0 || entryPrice <= 0 || exitPrice <= 0) {
    return {
      buyValue: 0,
      sellValue: 0,
      turnover: 0,
      brokerage: 0,
      stt: 0,
      nseTxnCharge: 0,
      stampDuty: 0,
      sebiFee: 0,
      gst: 0,
      totalCharges: 0,
    };
  }

  const buyPrice = direction === 'LONG' ? entryPrice : exitPrice;
  const sellPrice = direction === 'LONG' ? exitPrice : entryPrice;

  const buyValue = buyPrice * qty;
  const sellValue = sellPrice * qty;
  const turnover = buyValue + sellValue;

  const buyBrokerage = Math.min(BROKERAGE_CAP, buyValue * BROKERAGE_RATE);
  const sellBrokerage = Math.min(BROKERAGE_CAP, sellValue * BROKERAGE_RATE);
  const brokerage = buyBrokerage + sellBrokerage;

  const stt = sellValue * STT_SELL_RATE;
  const nseTxnCharge = turnover * NSE_TXN_RATE;
  const stampDuty = buyValue * STAMP_DUTY_BUY_RATE;
  const sebiFee = turnover * SEBI_TURNOVER_RATE;
  const gst = (brokerage + nseTxnCharge + sebiFee) * GST_RATE;

  const totalCharges = brokerage + stt + nseTxnCharge + stampDuty + sebiFee + gst;

  return {
    buyValue: round2(buyValue),
    sellValue: round2(sellValue),
    turnover: round2(turnover),
    brokerage: round2(brokerage),
    stt: round2(stt),
    nseTxnCharge: round2(nseTxnCharge),
    stampDuty: round2(stampDuty),
    sebiFee: round2(sebiFee),
    gst: round2(gst),
    totalCharges: round2(totalCharges),
  };
}

export function calculateTradePnl(
  entryPrice: number,
  exitPrice: number,
  qty: number,
  direction: TradeDirection,
): { grossPnl: number; charges: FeeBreakdown; netPnl: number } {
  const diff = direction === 'LONG' ? exitPrice - entryPrice : entryPrice - exitPrice;
  const grossPnl = round2(diff * qty);
  const charges = calculateFyersIntradayFees(entryPrice, exitPrice, qty, direction);
  const netPnl = round2(grossPnl - charges.totalCharges);
  return { grossPnl, charges, netPnl };
}

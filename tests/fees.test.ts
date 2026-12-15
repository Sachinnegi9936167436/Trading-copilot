import { describe, it, expect } from 'vitest';
import { calculateFyersIntradayFees, calculateTradePnl } from '../src/engine/fees.js';

describe('FYERS Intraday Charges Calculator', () => {
  it('computes accurate round-trip charges for ₹10,000 position (~₹10.63 - ₹11.50)', () => {
    // 10 shares @ ₹1,000 = ₹10,000 buy, ₹10,000 sell (₹20,000 turnover)
    const fees = calculateFyersIntradayFees(1000, 1000, 10, 'LONG');

    expect(fees.buyValue).toBe(10000);
    expect(fees.sellValue).toBe(10000);
    expect(fees.turnover).toBe(20000);
    // Brokerage: 0.03% of 10,000 = ₹3.00 per order -> ₹6.00 total
    expect(fees.brokerage).toBe(6);
    // STT: 0.025% on sell side = ₹2.50
    expect(fees.stt).toBe(2.5);
    // NSE txn: 0.00307% on 20,000 = ₹0.614 -> ₹0.61
    expect(fees.nseTxnCharge).toBe(0.61);
    // Stamp duty: 0.003% on buy side = ₹0.30
    expect(fees.stampDuty).toBe(0.3);
    // SEBI: 0.0001% on 20,000 = ₹0.02
    expect(fees.sebiFee).toBe(0.02);
    // GST: 18% of (6.00 + 0.614 + 0.02) = ₹1.19
    expect(fees.gst).toBe(1.19);
    // Total ~ ₹10.63 (under ₹11.50)
    expect(fees.totalCharges).toBeGreaterThan(10.5);
    expect(fees.totalCharges).toBeLessThanOrEqual(11.5);
  });

  it('caps brokerage at ₹20 per executed order for large turnover', () => {
    const fees = calculateFyersIntradayFees(1000, 1000, 100, 'LONG');
    // 0.03% of 100,000 = ₹30 -> capped at ₹20 per order -> ₹40 total
    expect(fees.brokerage).toBe(40);
  });

  it('computes Gross P&L and Net P&L for LONG and SHORT trades', () => {
    const longRes = calculateTradePnl(800, 808, 12, 'LONG');
    expect(longRes.grossPnl).toBe(96);
    expect(longRes.netPnl).toBeCloseTo(96 - longRes.charges.totalCharges, 2);

    const shortRes = calculateTradePnl(800, 792, 12, 'SHORT');
    expect(shortRes.grossPnl).toBe(96);
    expect(shortRes.netPnl).toBeCloseTo(96 - shortRes.charges.totalCharges, 2);
  });
});

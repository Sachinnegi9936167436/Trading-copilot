import { describe, expect, it } from 'vitest';
import { analyzeOptionChain, type OptionChainItem } from '../src/broker/optionAnalytics.js';
import type { OptionSuggestion } from '../src/types/index.js';

describe('Option Chain Analytics & Smart Strike Selection', () => {
  const fallback: OptionSuggestion = {
    contractSymbol: 'NSE:NIFTY26DEC24000CE',
    strike: 24000,
    optionType: 'CE',
    lotSize: 75,
    itmAlternative: '23950 CE',
  };

  const sampleChain: OptionChainItem[] = [
    { symbol: 'NSE:NIFTY26DEC23950CE', strike_price: 23950, option_type: 'CE', ltp: 185, oi: 100_000 },
    { symbol: 'NSE:NIFTY26DEC24000CE', strike_price: 24000, option_type: 'CE', ltp: 140, oi: 120_000 },
    { symbol: 'NSE:NIFTY26DEC24050CE', strike_price: 24050, option_type: 'CE', ltp: 100, oi: 300_000 },
    { symbol: 'NSE:NIFTY26DEC23950PE', strike_price: 23950, option_type: 'PE', ltp: 95, oi: 280_000 },
    { symbol: 'NSE:NIFTY26DEC24000PE', strike_price: 24000, option_type: 'PE', ltp: 130, oi: 240_000 },
    { symbol: 'NSE:NIFTY26DEC24050PE', strike_price: 24050, option_type: 'PE', ltp: 175, oi: 110_000 },
  ];

  it('computes PCR, OI walls, required capital, and selects ATM before 13:00 IST', () => {
    const morningMs = Date.parse('2026-12-15T10:30:00+05:30');
    const res = analyzeOptionChain(sampleChain, 24010, 'LONG', fallback, morningMs);

    expect(res.selectedMode).toBe('ATM');
    expect(res.strike).toBe(24000);
    expect(res.premiumLtp).toBe(140);
    expect(res.requiredCapital).toBe(140 * 75);
    expect(res.callWallStrike).toBe(24050);
    expect(res.putWallStrike).toBe(23950);
    expect(res.pcr).toBe(Number((630_000 / 520_000).toFixed(2)));
    expect(res.oiBiasWarning).toContain('Call OI Wall (24050)');
  });

  it('switches to 1-step ITM after 13:00 IST to avoid late-day theta decay', () => {
    const afternoonMs = Date.parse('2026-12-15T13:15:00+05:30');
    const res = analyzeOptionChain(sampleChain, 24010, 'LONG', fallback, afternoonMs);

    expect(res.selectedMode).toBe('ITM');
    expect(res.strike).toBe(23950);
    expect(res.contractSymbol).toBe('NSE:NIFTY26DEC23950CE');
    expect(res.premiumLtp).toBe(185);
  });

  it('detects intraday OICH bias, high IV warning, and forces ITM on expiry day', () => {
    const morningMs = Date.parse('2026-12-15T10:30:00+05:30');
    const expiryChain: OptionChainItem[] = [
      { symbol: 'NSE:NIFTY26DEC23950CE', strike_price: 23950, option_type: 'CE', ltp: 185, oi: 100_000, oich: 50_000, iv: 34.5 },
      { symbol: 'NSE:NIFTY26DEC24000CE', strike_price: 24000, option_type: 'CE', ltp: 140, oi: 120_000, oich: 60_000, iv: 32.0 },
      { symbol: 'NSE:NIFTY26DEC23950PE', strike_price: 23950, option_type: 'PE', ltp: 95, oi: 280_000, oich: 10_000, iv: 31.0 },
    ];

    const res = analyzeOptionChain(expiryChain, 24010, 'LONG', fallback, morningMs, {
      expiryDate: '15-12-2026',
    });

    expect(res.isExpiryDay).toBe(true);
    expect(res.selectedMode).toBe('ITM');
    expect(res.oichBias).toBe('BEARISH');
    expect(res.iv).toBe(34.5);
    expect(res.oiBiasWarning).toContain('Fresh Call writing');
    expect(res.oiBiasWarning).toContain('High IV (34.5%)');
  });
});

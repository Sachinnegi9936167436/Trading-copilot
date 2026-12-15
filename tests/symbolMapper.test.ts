import { describe, it, expect } from 'vitest';
import { resolveSymbol } from '../src/broker/symbolMapper.js';

describe('FYERS Symbol Mapper', () => {
  it('maps NSE equity symbol to NSE:<SYM>-EQ', () => {
    const res = resolveSymbol('sbin');
    expect(res.fyersSymbol).toBe('NSE:SBIN-EQ');
    expect(res.isOption).toBe(false);
    expect(res.subscriptions).toEqual(['NSE:SBIN-EQ']);
  });

  it('maps NIFTY to NSE:NIFTY50-INDEX', () => {
    const res = resolveSymbol('NIFTY');
    expect(res.fyersSymbol).toBe('NSE:NIFTY50-INDEX');
    expect(res.isOption).toBe(false);
    expect(res.subscriptions).toEqual(['NSE:NIFTY50-INDEX']);
  });

  it('maps option symbol and includes underlying spot index subscription', () => {
    const refDate = new Date('2026-12-14T10:00:00+05:30');
    const res = resolveSymbol('NIFTY 25900 CE', refDate);
    expect(res.fyersSymbol).toBe('NSE:NIFTY26DEC25900CE');
    expect(res.underlyingSymbol).toBe('NSE:NIFTY50-INDEX');
    expect(res.isOption).toBe(true);
    expect(res.subscriptions).toEqual(['NSE:NIFTY26DEC25900CE', 'NSE:NIFTY50-INDEX']);
  });
});

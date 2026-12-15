import fs from 'node:fs';
import path from 'node:path';
import type { NewsStatus } from '../types/index.js';
import { getIstMinutesOfDay, getIstWeekday, parseHHMM } from '../utils/time.js';

export interface MacroEvent {
  id: string;
  title: string;
  impact: 'HIGH' | 'MEDIUM' | 'LOW';
  timestampIst?: string;
  recurringWeekdayIst?: number;
  timeIst?: string;
  notes?: string;
}

interface MacroEventsFile {
  events: MacroEvent[];
}

const BEFORE_WINDOW_MS = 30 * 60_000;
const AFTER_WINDOW_MS = 15 * 60_000;

export class MacroCalendarLayer {
  private events: MacroEvent[] = [];

  constructor(filePath: string = path.resolve(process.cwd(), 'data/macro-events.json')) {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as MacroEventsFile;
      this.events = Array.isArray(parsed.events) ? parsed.events : [];
    }
  }

  evaluate(nowMs: number = Date.now()): NewsStatus {
    const weekdayIst = getIstWeekday(nowMs);
    const minutesOfDayIst = getIstMinutesOfDay(nowMs);

    for (const ev of this.events) {
      if (ev.impact !== 'HIGH') continue;

      if (ev.timestampIst) {
        const eventMs = Date.parse(ev.timestampIst);
        if (!Number.isNaN(eventMs)) {
          if (nowMs >= eventMs - BEFORE_WINDOW_MS && nowMs <= eventMs + AFTER_WINDOW_MS) {
            return {
              severity: 'BLOCK',
              source: 'MACRO_CALENDAR',
              reason: `High-impact event window: ${ev.title}`,
              blockedUntil: eventMs + AFTER_WINDOW_MS,
            };
          }
        }
      }

      if (ev.recurringWeekdayIst !== undefined && ev.timeIst) {
        if (weekdayIst === ev.recurringWeekdayIst) {
          const eventMin = parseHHMM(ev.timeIst);
          if (minutesOfDayIst >= eventMin - 30 && minutesOfDayIst <= eventMin + 15) {
            const remainingMs = (eventMin + 15 - minutesOfDayIst) * 60_000;
            return {
              severity: 'BLOCK',
              source: 'MACRO_CALENDAR',
              reason: `Recurring high-impact window: ${ev.title}`,
              blockedUntil: nowMs + Math.max(0, remainingMs),
            };
          }
        }
      }
    }

    return {
      severity: 'CLEAR',
      source: 'NONE',
      reason: 'No scheduled macro event in [-30m, +15m] window',
    };
  }
}

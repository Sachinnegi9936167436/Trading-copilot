const IST_TIMEZONE = 'Asia/Kolkata';

const istDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: IST_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const istTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: IST_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const istWeekdayFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: IST_TIMEZONE,
  weekday: 'short',
});

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** Returns YYYY-MM-DD in IST for a given epoch ms */
export function getIstDateString(timestampMs: number = Date.now()): string {
  return istDateFormatter.format(new Date(timestampMs));
}

/** Returns { hour, minute, second } in IST for a given epoch ms */
export function getIstTimeParts(timestampMs: number = Date.now()): {
  hour: number;
  minute: number;
  second: number;
} {
  const parts = istTimeFormatter.format(new Date(timestampMs)).split(':');
  return {
    hour: Number(parts[0]),
    minute: Number(parts[1]),
    second: Number(parts[2]),
  };
}

/** Returns 0 (Sun) - 6 (Sat) in IST */
export function getIstWeekday(timestampMs: number = Date.now()): number {
  const label = istWeekdayFormatter.format(new Date(timestampMs));
  return WEEKDAY_MAP[label] ?? 0;
}

/** Returns minutes since midnight IST */
export function getIstMinutesOfDay(timestampMs: number = Date.now()): number {
  const { hour, minute } = getIstTimeParts(timestampMs);
  return hour * 60 + minute;
}

/** Parses "HH:MM" into minutes since midnight */
export function parseHHMM(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** Returns true if timestampMs is at or after the configured IST cutoff (e.g. "15:10") */
export function isAtOrAfterIstTime(timestampMs: number, hhmm: string): boolean {
  return getIstMinutesOfDay(timestampMs) >= parseHHMM(hhmm);
}

/** Formats timestampMs as readable IST time e.g. "10:25:00 IST" */
export function formatIstTime(timestampMs: number): string {
  return `${istTimeFormatter.format(new Date(timestampMs))} IST`;
}

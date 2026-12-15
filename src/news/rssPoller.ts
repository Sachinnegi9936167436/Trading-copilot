import Parser from 'rss-parser';
import type { NewsSeverity } from '../types/index.js';
import type { CopilotStore } from '../db/index.js';

export interface RssNewsItem {
  guid: string;
  source: 'BSE' | 'RBI';
  title: string;
  link: string;
  severity: NewsSeverity;
  publishedAt: number;
}

const BSE_RSS_URL = 'https://www.bseindia.com/data/xml/notices.xml';
const RBI_RSS_URL = 'https://www.rbi.org.in/pressreleases_rss.xml';

const BLOCK_KEYWORDS = [
  'SEBI',
  'TRADING HALT',
  'SUSPENSION',
  'FRAUD',
  'DEFAULT',
  'INSOLVENCY',
  'REPO RATE',
  'MPC',
  'CRR',
  'EMERGENCY',
  'BAN',
  'PENALTY',
  'RAID',
];

const CAUTION_KEYWORDS = [
  'BOARD MEETING',
  'DIVIDEND',
  'RESULTS',
  'QUARTERLY',
  'ACQUISITION',
  'MERGER',
  'RBI',
  'PRESS RELEASE',
  'CLARIFICATION',
];

export function classifyHeadlineSeverity(
  title: string,
  watchedKeywords: string[] = [],
  requireKeywordMatch = false,
): NewsSeverity {
  const upper = title.toUpperCase();
  const hasWatchedSymbol =
    watchedKeywords.length > 0
      ? watchedKeywords.some((kw) => kw && upper.includes(kw.toUpperCase()))
      : !requireKeywordMatch;

  if (BLOCK_KEYWORDS.some((kw) => upper.includes(kw)) && hasWatchedSymbol) {
    return 'BLOCK';
  }
  if (CAUTION_KEYWORDS.some((kw) => upper.includes(kw)) && hasWatchedSymbol) {
    return 'CAUTION';
  }
  return 'CLEAR';
}

export class RssPollerLayer {
  private readonly parser = new Parser({ timeout: 8000 });
  private timer: NodeJS.Timeout | null = null;
  private latestAlert: { severity: NewsSeverity; reason: string; expiresAt: number } | null = null;
  private watchedKeywords: string[] = [];

  constructor(
    private readonly db: CopilotStore,
    private readonly onAlert?: (item: RssNewsItem) => void | Promise<void>,
  ) {}

  setWatchedSymbol(rawSymbol: string | null): void {
    if (!rawSymbol) {
      this.watchedKeywords = [];
      return;
    }
    const base = rawSymbol
      .replace(/^NSE:|^BSE:/i, '')
      .replace(/-EQ$|-INDEX$/i, '')
      .split(/\s+/)[0];
    this.watchedKeywords = base ? [base] : [];
  }

  private isInitialSeed = true;

  start(intervalMs = 60_000): void {
    this.stop();
    this.isInitialSeed = true;
    void this.pollOnce().finally(() => {
      this.isInitialSeed = false;
    });
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async pollOnce(): Promise<RssNewsItem[]> {
    const results: RssNewsItem[] = [];
    const feeds: Array<{ source: 'BSE' | 'RBI'; url: string }> = [
      { source: 'BSE', url: BSE_RSS_URL },
      { source: 'RBI', url: RBI_RSS_URL },
    ];

    for (const feedCfg of feeds) {
      try {
        const feed = await this.parser.parseURL(feedCfg.url);
        for (const entry of feed.items ?? []) {
          const guid = entry.guid || entry.link || entry.title;
          if (!guid || (await this.db.hasSeenNews(guid))) continue;

          const title = (entry.title ?? '').trim();
          if (!title) continue;

          const severity = classifyHeadlineSeverity(
            title,
            feedCfg.source === 'RBI' ? [] : this.watchedKeywords,
            feedCfg.source === 'BSE',
          );
          const now = Date.now();
          await this.db.markNewsSeen(guid, feedCfg.source, title, severity, now);

          if (this.isInitialSeed) continue;

          const item: RssNewsItem = {
            guid,
            source: feedCfg.source,
            title,
            link: entry.link ?? '',
            severity,
            publishedAt: entry.pubDate ? Date.parse(entry.pubDate) || now : now,
          };
          results.push(item);

          if (severity === 'BLOCK' || severity === 'CAUTION') {
            this.latestAlert = {
              severity,
              reason: `[${feedCfg.source}] ${title}`,
              expiresAt: now + 15 * 60_000,
            };
            await this.onAlert?.(item);
          }
        }
      } catch {
        // RSS network errors are non-fatal; will retry on next 60s poll
      }
    }

    return results;
  }

  getActiveSeverity(nowMs: number = Date.now()): {
    severity: NewsSeverity;
    reason: string;
    blockedUntil?: number;
  } {
    if (!this.latestAlert || nowMs > this.latestAlert.expiresAt) {
      return { severity: 'CLEAR', reason: 'No active RSS alerts' };
    }
    return {
      severity: this.latestAlert.severity,
      reason: this.latestAlert.reason,
      blockedUntil: this.latestAlert.expiresAt,
    };
  }
}

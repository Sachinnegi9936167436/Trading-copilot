import { MongoClient, type Collection, type Db } from 'mongodb';
import type {
  CompletedTrade,
  DailySummary,
  PersistedEngineSnapshot,
} from '../types/index.js';
import { getIstDateString } from '../utils/time.js';
import { buildDailySummary, type CopilotStore } from './types.js';

interface EngineStateDoc extends PersistedEngineSnapshot {
  _id: string;
}

interface TradeDoc extends CompletedTrade {
  _id: string;
}

interface NewsSeenDoc {
  _id: string;
  guid: string;
  source: string;
  title: string;
  severity: string;
  seenAt: number;
}

interface AppSettingDoc {
  _id: string;
  value: string;
  updatedAt: number;
}

const ENGINE_STATE_DOC_ID = 'singleton';

export class MongoCopilotDatabase implements CopilotStore {
  private readonly engineState: Collection<EngineStateDoc>;
  private readonly trades: Collection<TradeDoc>;
  private readonly newsSeen: Collection<NewsSeenDoc>;
  private readonly appSettings: Collection<AppSettingDoc>;

  private constructor(
    private readonly client: MongoClient,
    db: Db,
  ) {
    this.engineState = db.collection<EngineStateDoc>('engine_state');
    this.trades = db.collection<TradeDoc>('trades');
    this.newsSeen = db.collection<NewsSeenDoc>('news_seen');
    this.appSettings = db.collection<AppSettingDoc>('app_settings');
  }

  /**
   * Connects to MongoDB, ensures required indexes exist, and returns a ready store.
   */
  static async connect(uri: string, dbName?: string): Promise<MongoCopilotDatabase> {
    const client = new MongoClient(uri);
    await client.connect();
    const db = dbName ? client.db(dbName) : client.db();
    const store = new MongoCopilotDatabase(client, db);
    await store.ensureIndexes();
    return store;
  }

  private async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.trades.createIndex({ tradingDateIst: 1, exitedAt: 1 }),
      this.newsSeen.createIndex({ guid: 1 }, { unique: true }),
    ]);
  }

  async saveEngineSnapshot(snapshot: PersistedEngineSnapshot): Promise<void> {
    await this.engineState.updateOne(
      { _id: ENGINE_STATE_DOC_ID },
      { $set: { ...snapshot, _id: ENGINE_STATE_DOC_ID } },
      { upsert: true },
    );
  }

  async loadEngineSnapshot(): Promise<PersistedEngineSnapshot | null> {
    const doc = await this.engineState.findOne({ _id: ENGINE_STATE_DOC_ID });
    if (!doc) return null;

    return {
      state: doc.state,
      tradingDateIst: doc.tradingDateIst,
      watchedSymbol: doc.watchedSymbol,
      pendingSetup: doc.pendingSetup,
      openTrade: doc.openTrade,
      lockoutReason: doc.lockoutReason,
      updatedAt: doc.updatedAt,
    };
  }

  async insertCompletedTrade(trade: CompletedTrade): Promise<void> {
    await this.trades.insertOne({ ...trade, _id: trade.id });
  }

  async getTradesByDate(tradingDateIst: string = getIstDateString()): Promise<CompletedTrade[]> {
    const docs = await this.trades
      .find({ tradingDateIst })
      .sort({ exitedAt: 1 })
      .toArray();

    return docs.map(({ _id: _ignored, ...trade }) => trade);
  }

  async getDailySummary(
    tradingDateIst: string = getIstDateString(),
    isLockedOut = false,
  ): Promise<DailySummary> {
    const trades = await this.getTradesByDate(tradingDateIst);
    return buildDailySummary(tradingDateIst, trades, isLockedOut);
  }

  async hasSeenNews(guid: string): Promise<boolean> {
    const doc = await this.newsSeen.findOne({ _id: guid }, { projection: { _id: 1 } });
    return Boolean(doc);
  }

  async markNewsSeen(
    guid: string,
    source: string,
    title: string,
    severity: string,
    seenAt: number,
  ): Promise<void> {
    await this.newsSeen.updateOne(
      { _id: guid },
      { $setOnInsert: { _id: guid, guid, source, title, severity, seenAt } },
      { upsert: true },
    );
  }

  async saveFyersToken(token: string, updatedAt: number): Promise<void> {
    await this.appSettings.updateOne(
      { _id: 'fyers_access_token' },
      { $set: { _id: 'fyers_access_token', value: token, updatedAt } },
      { upsert: true },
    );
  }

  async loadFyersToken(): Promise<{ token: string; updatedAt: number } | null> {
    const doc = await this.appSettings.findOne({ _id: 'fyers_access_token' });
    return doc ? { token: doc.value, updatedAt: doc.updatedAt } : null;
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}

import type { AppConfig } from '../config/env.js';
import { MongoCopilotDatabase } from './mongo.js';
import { CopilotDatabase } from './sqlite.js';
import type { CopilotStore } from './types.js';

export type { CopilotStore } from './types.js';
export { buildDailySummary } from './types.js';
export { CopilotDatabase } from './sqlite.js';
export { MongoCopilotDatabase } from './mongo.js';

/**
 * Creates the configured persistence store (MongoDB when MONGODB_URI is set, otherwise SQLite).
 */
export async function createDatabase(config: AppConfig): Promise<CopilotStore> {
  if (config.MONGODB_URI) {
    return MongoCopilotDatabase.connect(
      config.MONGODB_URI,
      config.MONGODB_DB_NAME || undefined,
    );
  }
  return new CopilotDatabase(config.SQLITE_DB_PATH);
}

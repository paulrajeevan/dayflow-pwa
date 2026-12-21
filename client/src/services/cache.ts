import Dexie, { type Table } from 'dexie';

export interface CacheRecord {
  key: string;
  data: unknown;
  updatedAt: string;
}

class DayFlowCacheDB extends Dexie {
  cache!: Table<CacheRecord, string>;

  constructor() {
    super('dayflow-hub-cache');
    this.version(1).stores({
      cache: 'key, updatedAt',
    });
  }
}

export const cacheDb = new DayFlowCacheDB();

export async function setCached<T>(key: string, data: T): Promise<void> {
  try {
    await cacheDb.cache.put({
      key,
      data,
      updatedAt: new Date().toISOString(),
    });
  } catch {
    // ignore IndexedDB quota/privacy mode errors
  }
}

export async function getCached<T>(key: string): Promise<T | null> {
  try {
    const row = await cacheDb.cache.get(key);
    return row ? (row.data as T) : null;
  } catch {
    return null;
  }
}

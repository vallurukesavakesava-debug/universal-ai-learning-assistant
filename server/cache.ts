import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

interface CacheEntry<T> {
  value: T;
  createdAt: number;
  expiresAt: number;
}

const MAX_CACHE_ENTRIES = 120;
const MAX_DISK_ENTRIES = 240;
const DEFAULT_TTL_MS = 30 * 60 * 1000; // 30 minutes
const DISK_CACHE_DIR = path.join(os.tmpdir(), 'uala-persistent-cache-v1');

const store = new Map<string, CacheEntry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();
let diskDirReady: Promise<void> | null = null;

function ensureDiskDir(): Promise<void> {
  if (!diskDirReady) {
    diskDirReady = fs
      .mkdir(DISK_CACHE_DIR, { recursive: true })
      .then(() => undefined)
      .catch(() => {
        diskDirReady = null;
      });
  }
  return diskDirReady;
}

function diskFilePath(key: string): string {
  const safeHash = crypto.createHash('sha256').update(key).digest('hex');
  return path.join(DISK_CACHE_DIR, `${safeHash}.json`);
}

async function readDiskEntry<T>(key: string, now: number): Promise<CacheEntry<T> | null> {
  try {
    await ensureDiskDir();
    const fp = diskFilePath(key);
    const raw = await fs.readFile(fp, 'utf8');
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed.expiresAt !== 'number' || parsed.expiresAt <= now) {
      await fs.rm(fp, { force: true }).catch(() => {});
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function pruneDiskCache(): Promise<void> {
  try {
    await ensureDiskDir();
    const files = await fs.readdir(DISK_CACHE_DIR);
    if (files.length <= MAX_DISK_ENTRIES) return;
    const stats = await Promise.all(
      files.map(async (name) => {
        const fp = path.join(DISK_CACHE_DIR, name);
        try {
          const s = await fs.stat(fp);
          return { fp, mtimeMs: s.mtimeMs };
        } catch {
          return null;
        }
      })
    );
    const valid = stats.filter((x): x is { fp: string; mtimeMs: number } => Boolean(x));
    valid.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const toRemove = valid.slice(0, Math.max(0, valid.length - MAX_DISK_ENTRIES));
    await Promise.all(toRemove.map((f) => fs.rm(f.fp, { force: true }).catch(() => {})));
  } catch {
    // Non-fatal cache housekeeping failure
  }
}

async function writeDiskEntry<T>(key: string, entry: CacheEntry<T>): Promise<void> {
  try {
    await ensureDiskDir();
    const target = diskFilePath(key);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(entry), 'utf8');
    await fs.rename(tmp, target);
    void pruneDiskCache();
  } catch {
    // Non-fatal disk persistence failure; L1 memory cache remains active
  }
}

export function hashText(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);
}

export function makeCacheKey(namespace: string, payload: unknown): string {
  const serialized = JSON.stringify(payload);
  return `${namespace}:${crypto.createHash('sha256').update(serialized).digest('hex')}`;
}

function pruneExpired() {
  const now = Date.now();
  for (const [key, entry] of store.entries()) {
    if (entry.expiresAt <= now) {
      store.delete(key);
    }
  }
  while (store.size > MAX_CACHE_ENTRIES) {
    const oldestKey = store.keys().next().value;
    if (!oldestKey) break;
    store.delete(oldestKey);
  }
}

export function getCacheStats() {
  pruneExpired();
  return {
    entries: store.size,
    maxEntries: MAX_CACHE_ENTRIES,
    inFlightRequests: inFlight.size,
    persistentDiskCache: true,
  };
}

export async function withCacheAndDedup<T>(
  key: string,
  options: { bypassCache?: boolean; ttlMs?: number; persist?: boolean },
  factory: () => Promise<T>
): Promise<{ value: T; cached: boolean }> {
  const now = Date.now();
  const bypass = Boolean(options.bypassCache);
  const persist = Boolean(options.persist);

  if (!bypass) {
    // L1: Memory cache
    const existing = store.get(key) as CacheEntry<T> | undefined;
    if (existing && existing.expiresAt > now) {
      store.delete(key);
      store.set(key, existing);
      return { value: existing.value, cached: true };
    }

    // L2: Persistent disk cache (survives server restarts so TTS quota is never wasted)
    if (persist) {
      const diskEntry = await readDiskEntry<T>(key, now);
      if (diskEntry) {
        pruneExpired();
        store.set(key, diskEntry);
        return { value: diskEntry.value, cached: true };
      }
    }
  }

  // Deduplicate identical concurrent in-flight requests so double-clicks never waste quota
  const pending = inFlight.get(key) as Promise<T> | undefined;
  if (pending) {
    const value = await pending;
    return { value, cached: false };
  }

  const runPromise = (async () => {
    const result = await factory();
    const entry: CacheEntry<T> = {
      value: result,
      createdAt: Date.now(),
      expiresAt: Date.now() + (options.ttlMs ?? DEFAULT_TTL_MS),
    };
    pruneExpired();
    store.set(key, entry);
    if (persist) {
      void writeDiskEntry(key, entry);
    }
    return result;
  })();

  inFlight.set(key, runPromise);
  try {
    const value = await runPromise;
    return { value, cached: false };
  } finally {
    inFlight.delete(key);
  }
}

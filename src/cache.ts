/**
 * 軽量キャッシュ。KV バインディングがあれば KV、無ければ Cache API（caches.default）、
 * どちらも無い環境（テスト等）ではキャッシュしない。
 */
export interface JsonCache {
  get<T>(key: string): Promise<T | null>;
  put(key: string, value: unknown, ttlSeconds: number): Promise<void>;
}

const CACHE_ORIGIN = "https://rew-subsidy-cache.internal/";

export function createCache(kv?: KVNamespace): JsonCache {
  if (kv) {
    return {
      async get<T>(key: string) {
        try {
          return (await kv.get<T>(key, "json")) ?? null;
        } catch {
          return null;
        }
      },
      async put(key, value, ttl) {
        try {
          // KV の expirationTtl は 60 秒以上
          await kv.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, ttl) });
        } catch {
          /* キャッシュ失敗は無視 */
        }
      },
    };
  }
  const cacheStorage = (globalThis as { caches?: CacheStorage & { default?: Cache } }).caches;
  const cache = cacheStorage?.default;
  if (!cache) return noCache;
  const toReq = (key: string) => new Request(CACHE_ORIGIN + encodeURIComponent(key));
  return {
    async get<T>(key: string) {
      try {
        const res = await cache.match(toReq(key));
        return res ? ((await res.json()) as T) : null;
      } catch {
        return null;
      }
    },
    async put(key, value, ttl) {
      try {
        await cache.put(
          toReq(key),
          new Response(JSON.stringify(value), {
            headers: { "content-type": "application/json", "cache-control": `max-age=${ttl}` },
          }),
        );
      } catch {
        /* 無視 */
      }
    },
  };
}

export const noCache: JsonCache = {
  async get() {
    return null;
  },
  async put() {},
};

import { createCache } from "../cache";
import type { Env } from "../types";
import { JGrantsSource } from "./jgrants";
import type { SubsidySource } from "./types";

export type { SubsidySource } from "./types";

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

/**
 * 有効なデータソース一覧。
 *
 * 将来の追加例（MVPでは未実装）:
 *   - RinyaSource   : 林野庁「補助事業・公募情報」ページ
 *   - EnvSource     : 環境省 脱炭素・GX 関連の公募一覧
 *   - MetiGxSource  : 経産省 / NEDO GX 関連公募
 * いずれも SubsidySource を実装し、ここに push するだけで search_subsidies の対象になる。
 */
export function createSources(env: Env): SubsidySource[] {
  const cache = createCache(env.SUBSIDY_CACHE);
  return [
    new JGrantsSource({
      cache,
      searchTtlSeconds: num(env.CACHE_TTL_SECONDS, 10800),
      detailTtlSeconds: num(env.DETAIL_CACHE_TTL_SECONDS, 21600),
    }),
  ];
}

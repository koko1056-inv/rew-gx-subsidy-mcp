import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JGrantsSource } from "../src/sources/jgrants";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
export const fixture = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));

/** テスト基準時刻（2026-12-22 18:00 JST） */
export const NOW = new Date("2026-12-22T09:00:00Z");

export const DETAIL_IDS = ["a0WJ200000CDY5VMAX", "a0WJ200000CDZ2OMAX", "a0WJ200000CDeRiMAL"];

/** 「森林」系で実際にヒットする募集中案件（東京都 森林認証取得支援） */
const FOREST_CERT_SUMMARY = {
  id: "a0WJ200000CDY5VMAX",
  name: "S-00008438",
  title: "令和8年度　農林水産物認証取得支援事業（森林認証取得支援事業）補助金",
  target_area_search: "東京都",
  subsidy_max_limit: 400000,
  acceptance_start_datetime: "2026-04-15T00:00:00.000Z",
  acceptance_end_datetime: "2027-02-26T08:00:00.000Z",
  target_number_of_employees: "従業員数の制約なし",
  institution_name: null,
};

export interface MockLog {
  urls: string[];
}

/**
 * Jグランツ API のモック fetch。
 *  - 一覧: keyword=林業 / 森林 のとき fixture（実データ 13件、ノイズ含む・林業系は締切済）＋森林認証 1件、
 *          keyword=GX のとき建築GX 1件、それ以外は 0件
 *  - 詳細: fixture にある id のみ
 */
export function mockFetch(log: MockLog = { urls: [] }, opts: { failKeyword?: string } = {}): typeof fetch {
  const list = fixture("list-ringyo.json");
  return (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    log.urls.push(url.toString());
    if (url.pathname.endsWith("/v1/public/subsidies")) {
      const kw = url.searchParams.get("keyword");
      if (kw === opts.failKeyword) return new Response("err", { status: 500 });
      let result: unknown[] = [];
      if (kw === "林業" || kw === "森林") result = [...list.result, FOREST_CERT_SUMMARY];
      if (kw === "GX") {
        result = [
          {
            id: "a0WJ200000CDZ2OMAX",
            name: "S-00009181",
            title: "令和8年度　建築GX・DX推進事業",
            target_area_search: "全国",
            subsidy_max_limit: 0,
            acceptance_start_datetime: "2026-07-01T01:00:00.000Z",
            acceptance_end_datetime: "2026-12-31T14:59:00.000Z",
            target_number_of_employees: "従業員数の制約なし",
            institution_name: null,
          },
        ];
      }
      if (url.searchParams.get("acceptance") === "1") {
        result = (result as { acceptance_end_datetime: string }[]).filter((r) => new Date(r.acceptance_end_datetime) > NOW);
      }
      return Response.json({ metadata: { resultset: { count: result.length } }, result });
    }
    const m = url.pathname.match(/\/v2\/public\/subsidies\/id\/(.+)$/);
    if (m && DETAIL_IDS.includes(m[1])) return Response.json(fixture(`detail-${m[1]}.json`));
    return Response.json({ message: "not found" }, { status: 404 });
  }) as typeof fetch;
}

export const mockSource = (log?: MockLog, opts?: { failKeyword?: string }) => new JGrantsSource({ fetchFn: mockFetch(log, opts) });

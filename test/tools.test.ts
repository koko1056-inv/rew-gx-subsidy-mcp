import { describe, expect, it } from "vitest";
import { evaluateFit } from "../src/fit";
import { loadRewProfile } from "../src/rew-profile";
import { evaluateRewFit, getSubsidyDetail, searchSubsidies } from "../src/tools";
import { NOW, mockSource, type MockLog } from "./helpers";

const FOREST_CERT = "a0WJ200000CDY5VMAX"; // 東京都 森林認証取得支援（実データ）
const BUILD_GX = "a0WJ200000CDZ2OMAX"; // 建築GX・DX推進事業（全国）
const SMOKING = "a0WJ200000CDeRiMAL"; // 受動喫煙防止対策助成金（ノイズ）

describe("search_subsidies", () => {
  it("複数キーワードの結果を id で重複排除し、ノイズを足切りする", async () => {
    const log: MockLog = { urls: [] };
    const out = await searchSubsidies([mockSource(log)], { category: "forestry", status: "all", enrich_top: 0 }, NOW);
    const ids = out.results.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(out.query.keywords).toEqual(expect.arrayContaining(["林業", "森林"]));
    // 林業 と 森林 の両方でヒット → 1件に集約され、森林認証が残る
    expect(ids).toEqual([FOREST_CERT]);
    // ノイズ（受動喫煙・起業家支援）は未締切でも除外
    expect(out.filtered_out_as_noise).toBeGreaterThanOrEqual(2);
    // 一覧APIは acceptance=0 で呼ばれている
    expect(log.urls.filter((u) => u.includes("/v1/")).every((u) => u.includes("acceptance=0"))).toBe(true);
  });

  it("status=all は締切済みを除き、公募予定・募集中を残す", async () => {
    const out = await searchSubsidies([mockSource()], { category: "forestry", status: "all", enrich_top: 0 }, NOW);
    expect(out.results.every((r) => r.status !== "締切済")).toBe(true);
    expect(out.results.some((r) => r.title.includes("令和３年度"))).toBe(false);
  });

  it("status=open は acceptance=1 で検索する", async () => {
    const log: MockLog = { urls: [] };
    await searchSubsidies([mockSource(log)], { category: "forestry", status: "open", enrich_top: 0 }, NOW);
    expect(log.urls.filter((u) => u.includes("/v1/")).every((u) => u.includes("acceptance=1"))).toBe(true);
  });

  it("region で対象地域を絞る（全国は常に含む）", async () => {
    const out = await searchSubsidies([mockSource()], { category: "all", status: "all", region: "大阪府", enrich_top: 0 }, NOW);
    expect(out.results.every((r) => !r.target_area || r.target_area.includes("全国") || r.target_area.includes("大阪") || r.target_area.includes("近畿"))).toBe(true);
    expect(out.results.some((r) => r.id === BUILD_GX)).toBe(true);
    expect(out.results.some((r) => r.id === FOREST_CERT)).toBe(false);
  });

  it("上位を詳細取得して補助率・要約を補い、limit を守る", async () => {
    const out = await searchSubsidies([mockSource()], { category: "all", status: "all", limit: 3, enrich_top: 10 }, NOW);
    expect(out.results.length).toBeLessThanOrEqual(3);
    const gx = (await searchSubsidies([mockSource()], { category: "gx", status: "all", enrich_top: 5 }, NOW)).results.find((r) => r.id === BUILD_GX);
    expect(gx?.detail_fetched).toBe(true);
    expect(gx?.summary).toBeTruthy();
    expect(gx?.official_url).toContain("jgrants-portal.go.jp/subsidy/");
    expect(gx?.deadline_jst).toBe("2026-12-31 23:59 JST");
    expect(gx?.days_left).toBe(9);
  });

  it("一部キーワードの API 失敗は warnings に入れて続行", async () => {
    const out = await searchSubsidies([mockSource(undefined, { failKeyword: "森林" })], { category: "forestry", status: "all", enrich_top: 0 }, NOW);
    expect(out.warnings.some((w) => w.includes("森林"))).toBe(true);
    expect(out.count).toBeGreaterThan(0);
  });
});

describe("get_subsidy_detail", () => {
  it("本文をテキスト化し、対象者・対象経費・期間を構造化、添付は名前のみ", async () => {
    const d = await getSubsidyDetail([mockSource()], FOREST_CERT, NOW);
    expect(d).not.toBeNull();
    expect(d!.title).toContain("森林認証");
    expect(d!.subsidy_rate).toBe("1/２以内");
    expect(d!.subsidy_max_limit_text).toBe("40万円");
    expect(d!.eligibility).toContain("森林の所有者");
    expect(d!.eligible_expenses).toBeTruthy();
    expect(d!.acceptance_period.end_jst).toBe("2027-02-26 17:00 JST");
    expect(d!.official_url).toBe(`https://www.jgrants-portal.go.jp/subsidy/${FOREST_CERT}`);
    expect(d!.detail_text_excerpt).not.toMatch(/<\/?(p|span|strong)/);
    const json = JSON.stringify(d);
    expect(json).not.toContain("(omitted)"); // base64 本体（data）は返さない
  });

  it("存在しない ID は null", async () => {
    expect(await getSubsidyDetail([mockSource()], "a0WJ00000000000000", NOW)).toBeNull();
    expect(await getSubsidyDetail([mockSource()], "../../etc", NOW)).toBeNull();
  });
});

describe("evaluate_rew_fit", () => {
  const { profile } = loadRewProfile();

  it("林業案件: 領域一致・締切・金額・未確定要件（所在地未設定）を返す", async () => {
    const out = await evaluateRewFit([mockSource()], profile, { subsidy_id: FOREST_CERT }, NOW);
    const r = out.results[0];
    expect(r.domain_match.matched.map((m) => m.domain)).toEqual(expect.arrayContaining(["forestry", "timber"]));
    expect(r.deadline.days_left).toBe(66);
    expect(r.deadline.category).toBe("余裕");
    expect(r.amount.subsidy_max_limit).toBe(400000);
    expect(r.amount.scale).toBe("小規模(〜100万円)");
    const area = r.hurdles.find((h) => h.item === "地域制約");
    expect(area?.status).toBe("要確認");
    expect(r.unresolved_requirements.join()).toContain("東京都");
    expect(r.unresolved_requirements.join()).toContain("プロフィール未設定");
    expect(r.next_actions.length).toBeGreaterThan(0);
    expect(["S", "A", "B", "C", "D"]).toContain(r.rank);
    expect(r.score_breakdown.length).toBeGreaterThanOrEqual(5);
  });

  it("所在地が対象外なら『不適合の可能性』で減点、一致なら減点が小さい", async () => {
    const osaka = loadRewProfile('{"company":{"location_prefecture":"大阪府"}}').profile;
    const tokyo = loadRewProfile('{"company":{"location_prefecture":"東京都"}}').profile;
    const a = (await evaluateRewFit([mockSource()], osaka, { subsidy_id: FOREST_CERT }, NOW)).results[0];
    const b = (await evaluateRewFit([mockSource()], tokyo, { subsidy_id: FOREST_CERT }, NOW)).results[0];
    expect(a.hurdles.find((h) => h.item === "地域制約")?.status).toBe("不適合の可能性");
    expect(b.fit_score).toBeGreaterThan(a.fit_score);
  });

  it("無関係な案件は低スコア（上限30）", async () => {
    const r = (await evaluateRewFit([mockSource()], profile, { subsidy_id: SMOKING }, NOW)).results[0];
    expect(r.domain_match.matched.length).toBe(0);
    // 本文の業種一覧「農業、林業」などは weak_signals 扱い
    expect(r.domain_match.weak_signals.length).toBeGreaterThan(0);
    expect(r.fit_score).toBeLessThanOrEqual(30);
    expect(r.rank).toBe("D");
  });

  it("締切が近い案件は『短い』、締切済みはスコア上限20", async () => {
    const r = (await evaluateRewFit([mockSource()], profile, { subsidy_id: BUILD_GX }, NOW)).results[0];
    expect(r.deadline.category).toBe("短い");
    const later = (await evaluateRewFit([mockSource()], profile, { subsidy_id: BUILD_GX }, new Date("2027-01-10T00:00:00Z"))).results[0];
    expect(later.deadline.category).toBe("締切済");
    expect(later.fit_score).toBeLessThanOrEqual(20);
  });

  it("project_note の語と領域の重なりを返し、加点する", async () => {
    const src = mockSource();
    const without = (await evaluateRewFit([src], profile, { subsidy_id: FOREST_CERT }, NOW)).results[0];
    const withNote = (await evaluateRewFit([src], profile, { subsidy_id: FOREST_CERT, project_note: "多摩産材の森林認証を取得してCLT製品を販売したい" }, NOW)).results[0];
    expect(withNote.project_note_alignment?.overlapping_domains).toEqual(expect.arrayContaining(["forestry"]));
    expect(withNote.project_note_alignment?.note_terms_found_in_subsidy).toEqual(expect.arrayContaining(["多摩産材", "森林認証"]));
    expect(withNote.score_breakdown.some((b) => b.item === "検討中の取り組みとの一致")).toBe(true);
    expect(without.project_note_alignment).toBeNull();
  });

  it("複数 ID をまとめて評価し、スコア順に並べる・見つからない ID を返す", async () => {
    const out = await evaluateRewFit([mockSource()], profile, { subsidy_ids: [SMOKING, FOREST_CERT, "a0WJ00000000000000"] }, NOW);
    expect(out.evaluated).toBe(2);
    expect(out.not_found).toEqual(["a0WJ00000000000000"]);
    expect(out.ranking[0].fit_score).toBeGreaterThanOrEqual(out.ranking[1].fit_score);
  });

  it("評価基準と呼び出し元向けガイダンスを含む", async () => {
    const r = (await evaluateRewFit([mockSource()], profile, { subsidy_id: BUILD_GX }, NOW)).results[0];
    expect(r.evaluation_criteria).toContain("fit_score");
    expect(r.caller_guidance).toContain("最終的");
    expect(typeof evaluateFit).toBe("function");
  });
});

import { describe, expect, it } from "vitest";
import { extractKnownSections, htmlToText, splitSections } from "../src/html";
import { queryKeywords, splitUserKeyword } from "../src/keywords";
import { areaMatches, normalizePrefecture } from "../src/region";
import { MIN_RELEVANCE, containsWord, normalize, scoreRelevance } from "../src/relevance";
import { DEFAULT_REW_PROFILE, loadRewProfile, unsetCompanyFields } from "../src/rew-profile";
import { normalizeDate, pickCurrentRound, splitMulti } from "../src/sources/jgrants";
import type { SubsidySummary } from "../src/types";
import { daysBetween, formatJst, formatYen } from "../src/util";
import { NOW } from "./helpers";

const summary = (title: string): SubsidySummary => ({
  id: "x",
  name: null,
  title,
  institution_name: null,
  target_area: "全国",
  subsidy_max_limit: null,
  acceptance_start: null,
  acceptance_end: null,
  target_number_of_employees: null,
  source: "jgrants",
});

describe("html", () => {
  it("HTML をプレーンテキスト化し、エンティティを復号する", () => {
    const t = htmlToText('<p><strong>■対象者</strong></p><p>中小企業&amp;個人<br>森林所有者</p><ul><li>A</li><li>B</li></ul><a href="https://x.jp">要領</a>');
    expect(t).toContain("■対象者");
    expect(t).toContain("中小企業&個人\n森林所有者");
    expect(t).toContain("・A");
    expect(t).toContain("要領（https://x.jp）");
    expect(t).not.toMatch(/<[^>]+>/);
  });

  it("■ / 【】 見出しで節に分け、既知の項目を抽出する", () => {
    const text = "■目的・概要\n森林を守る\n■補助対象者\n林業経営体\n【対象経費】機械購入費\n■申請方法\nJグランツで申請";
    expect(splitSections(text).map((s) => s.heading)).toEqual(["目的・概要", "補助対象者", "対象経費", "申請方法"]);
    const sec = extractKnownSections(text);
    expect(sec.overview).toContain("森林を守る");
    expect(sec.eligibility).toContain("林業経営体");
    expect(sec.eligible_expenses).toContain("機械購入費");
    expect(sec.application_method).toContain("Jグランツ");
  });
});

describe("keywords", () => {
  it("all は各カテゴリから少数を選び、ユーザー語を先頭に重複なく並べる", () => {
    const k = queryKeywords("all", "CLT 林業 a");
    expect(k[0]).toBe("CLT");
    expect(new Set(k).size).toBe(k.length);
    expect(k.every((w) => w.length >= 2 && !/\s/.test(w))).toBe(true);
    expect(k.length).toBeLessThanOrEqual(12);
  });
  it("スペースを含む語は分割し、1文字語は除外", () => {
    expect(splitUserKeyword("木材　GX,a 脱炭素")).toEqual(["木材", "GX", "脱炭素"]);
  });
});

describe("relevance", () => {
  it("表記ゆれ（全角英数・大小）を吸収", () => {
    expect(normalize("ＧＸ推進")).toBe("gx推進");
    expect(containsWord("ＧＸ推進事業", "GX")).toBe(true);
    expect(containsWord("AI活用", "AI")).toBe(true);
    expect(containsWord("e-mail で提出", "AI")).toBe(false);
    expect(containsWord("CO2削減", "CO2")).toBe(true);
  });
  it("林業タイトルは閾値以上、無関係タイトルは閾値未満（ノイズ足切り）", () => {
    const good = scoreRelevance({ summary: summary("林業機械化促進事業"), hitCount: 1, categories: ["forestry", "timber", "gx", "sustainability", "dx"], userKeywords: [] });
    const noise = scoreRelevance({ summary: summary("受動喫煙防止対策助成金"), hitCount: 1, categories: ["forestry", "timber", "gx", "sustainability", "dx"], userKeywords: [] });
    expect(good.score).toBeGreaterThanOrEqual(MIN_RELEVANCE);
    expect(good.categories).toContain("forestry");
    expect(noise.score).toBeLessThan(MIN_RELEVANCE);
  });
  it("複数カテゴリ時は林業・木材をサステナより重く評価", () => {
    const cats = ["forestry", "timber", "gx", "sustainability", "dx"] as const;
    const forest = scoreRelevance({ summary: summary("森林整備事業"), hitCount: 1, categories: [...cats], userKeywords: [] });
    const sus = scoreRelevance({ summary: summary("資源循環事業"), hitCount: 1, categories: [...cats], userKeywords: [] });
    expect(forest.score).toBeGreaterThan(sus.score);
  });
  it("ユーザー指定語のタイトル一致で加点", () => {
    const r = scoreRelevance({ summary: summary("CLT活用促進"), hitCount: 1, categories: ["gx"], userKeywords: ["CLT"] });
    expect(r.score).toBeGreaterThanOrEqual(6);
  });
});

describe("region", () => {
  it("都道府県名の正規化と地方・全国の扱い", () => {
    expect(normalizePrefecture("岐阜")).toBe("岐阜県");
    expect(areaMatches("全国", "岐阜県")).toBe(true);
    expect(areaMatches("中部地方 / 岐阜県", "岐阜")).toBe(true);
    expect(areaMatches("中部地方", "岐阜県")).toBe(true);
    expect(areaMatches("東京都", "岐阜県")).toBe(false);
    expect(areaMatches(null, "岐阜県")).toBe(true);
  });
});

describe("jgrants helpers", () => {
  it("multi 値の分割・日付正規化", () => {
    expect(splitMulti("農業、林業 / 建設業")).toEqual(["農業、林業", "建設業"]);
    expect(normalizeDate("2026-09-30T15:00Z")).toBe("2026-09-30T15:00:00.000Z");
    expect(normalizeDate("bad")).toBeNull();
  });
  it("現在受付中の公募回を優先して選ぶ", () => {
    const rounds = [
      { target_area: null, target_area_detail: null, fiscal_year_round: "1次", acceptance_start: "2026-01-01T00:00:00Z", acceptance_end: "2026-03-01T00:00:00Z", project_end_deadline: null },
      { target_area: null, target_area_detail: null, fiscal_year_round: "2次", acceptance_start: "2026-12-01T00:00:00Z", acceptance_end: "2027-01-15T00:00:00Z", project_end_deadline: null },
      { target_area: null, target_area_detail: null, fiscal_year_round: "3次", acceptance_start: "2027-04-01T00:00:00Z", acceptance_end: "2027-05-01T00:00:00Z", project_end_deadline: null },
    ];
    expect(pickCurrentRound(rounds, NOW)?.fiscal_year_round).toBe("2次");
    expect(pickCurrentRound(rounds.filter((r) => r.fiscal_year_round !== "2次"), NOW)?.fiscal_year_round).toBe("3次");
  });
});

describe("util", () => {
  it("日数・日時・金額の表示", () => {
    expect(daysBetween(NOW, new Date("2026-12-31T14:59:00Z"))).toBe(9);
    expect(formatJst("2026-12-31T14:59:00Z")).toBe("2026-12-31 23:59 JST");
    expect(formatYen(400000)).toBe("40万円");
    expect(formatYen(1_000_000_000)).toBe("10億円");
    expect(formatYen(null)).toContain("不明");
  });
});

describe("rew-profile", () => {
  it("登記情報は未設定（null）がデフォルト", () => {
    expect(DEFAULT_REW_PROFILE.company.employees).toBeNull();
    expect(DEFAULT_REW_PROFILE.company.capital_jpy).toBeNull();
    expect(DEFAULT_REW_PROFILE.company.location_prefecture).toBeNull();
    expect(unsetCompanyFields(DEFAULT_REW_PROFILE)).toContain("employees");
  });
  it("REW_PROFILE_JSON を部分マージ、不正 JSON は警告してデフォルト", () => {
    const { profile } = loadRewProfile('{"company":{"location_prefecture":"東京都","employees":10},"min_prep_days":30}');
    expect(profile.company.location_prefecture).toBe("東京都");
    expect(profile.company.employees).toBe(10);
    expect(profile.company.capital_jpy).toBeNull();
    expect(profile.min_prep_days).toBe(30);
    expect(profile.domains.length).toBe(DEFAULT_REW_PROFILE.domains.length);
    const bad = loadRewProfile("{oops");
    expect(bad.warning).toBeTruthy();
    expect(bad.profile.company.employees).toBeNull();
  });
});

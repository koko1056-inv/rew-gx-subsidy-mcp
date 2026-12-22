import { evaluateFit, type FitResult } from "./fit";
import { extractKnownSections, truncate } from "./html";
import { CATEGORIES, PRESETS, queryKeywords, splitUserKeyword, type Category } from "./keywords";
import { areaMatches } from "./region";
import { MIN_RELEVANCE, scoreRelevance } from "./relevance";
import type { RewProfile } from "./rew-profile";
import type { SubsidySource } from "./sources/types";
import type { SubsidyDetail, SubsidySummary } from "./types";
import { daysBetween, formatJst, formatYen, mapLimit } from "./util";

/** 1回のツール呼び出しで使う外部リクエスト上限（Workers 無料プランのサブリクエスト上限 50 に配慮） */
export const MAX_SEARCH_QUERIES = 14;
export const MAX_DETAIL_ENRICH = 10;
export const MAX_EVALUATE_BATCH = 5;

export interface SearchInput {
  keyword?: string;
  category?: Category | "all";
  region?: string;
  status?: "open" | "all";
  limit?: number;
  /** 上位何件の詳細を取得して補助率・要約・関連度を補うか（0 で詳細取得しない） */
  enrich_top?: number;
}

export interface SearchItem {
  id: string;
  title: string;
  institution_name: string | null;
  subsidy_rate: string | null;
  subsidy_max_limit: number | null;
  subsidy_max_limit_text: string;
  acceptance_start: string | null;
  deadline: string | null;
  deadline_jst: string | null;
  days_left: number | null;
  status: "募集中" | "公募予定" | "締切済" | "不明";
  target_area: string | null;
  target_number_of_employees: string | null;
  summary: string | null;
  official_url: string;
  relevance: { score: number; categories: string[]; matched_keywords: string[] };
  detail_fetched: boolean;
  source: string;
}

export interface SearchOutput {
  query: { keywords: string[]; category: string; region: string | null; status: string };
  total_candidates: number;
  filtered_out_as_noise: number;
  count: number;
  results: SearchItem[];
  warnings: string[];
  note: string;
}

export function statusOf(s: { acceptance_start: string | null; acceptance_end: string | null }, now: Date): SearchItem["status"] {
  const t = now.getTime();
  const st = s.acceptance_start ? new Date(s.acceptance_start).getTime() : NaN;
  const en = s.acceptance_end ? new Date(s.acceptance_end).getTime() : NaN;
  if (!Number.isNaN(st) && st > t) return "公募予定";
  if (!Number.isNaN(en) && en < t) return "締切済";
  if (!Number.isNaN(en) || !Number.isNaN(st)) return "募集中";
  return "不明";
}

function summarize(d: SubsidyDetail): string | null {
  const src = d.catch_phrase?.trim() || extractKnownSections(d.detail_text, 400).overview || d.detail_text;
  if (!src) return null;
  return truncate(src.replace(/【[^】]*】\n?/g, "").replace(/\s*\n\s*/g, " ").trim(), 160);
}

export async function searchSubsidies(sources: SubsidySource[], input: SearchInput, now = new Date()): Promise<SearchOutput> {
  const category = input.category ?? "all";
  const status = input.status ?? "open";
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
  const enrichTop = Math.min(Math.max(input.enrich_top ?? 8, 0), MAX_DETAIL_ENRICH);
  const userKeywords = input.keyword ? splitUserKeyword(input.keyword) : [];
  const keywords = queryKeywords(category, input.keyword).slice(0, MAX_SEARCH_QUERIES);
  const warnings: string[] = [];
  if (input.keyword && userKeywords.length === 0) warnings.push("keyword は2文字以上で指定してください（1文字語は無視しました）");

  // 1) キーワードごとに検索 → id 単位でマージ
  const merged = new Map<string, { s: SubsidySummary; hits: Set<string> }>();
  const tasks = sources.flatMap((src) => keywords.map((k) => ({ src, k })));
  await mapLimit(tasks, 6, async ({ src, k }) => {
    try {
      const items = await src.search({ keyword: k, openOnly: status === "open" });
      for (const s of items) {
        const e = merged.get(s.id);
        if (e) e.hits.add(k);
        else merged.set(s.id, { s, hits: new Set([k]) });
      }
    } catch (e) {
      warnings.push(`「${k}」の検索に失敗: ${(e as Error).message}`);
    }
  });

  // 2) 期間・地域で絞り込み
  let cands = [...merged.values()];
  if (status === "all") {
    // 公募予定を含む: 締切が未来 or 開始が未来（期間不明も残す）
    cands = cands.filter(({ s }) => statusOf(s, now) !== "締切済");
  }
  if (input.region) {
    const r = input.region;
    cands = cands.filter(({ s }) => areaMatches(s.target_area, r));
  }

  const cats: Category[] = category === "all" ? CATEGORIES : [category];
  const scored = cands.map((c) => ({
    ...c,
    detail: null as SubsidyDetail | null,
    rel: scoreRelevance({ summary: c.s, hitCount: c.hits.size, categories: cats, userKeywords }),
  }));
  scored.sort((a, b) => b.rel.score - a.rel.score || b.hits.size - a.hits.size);

  // 3) 上位 N 件だけ詳細取得して補助率・要約・関連度を補う
  const toEnrich = scored.slice(0, enrichTop);
  await mapLimit(toEnrich, 5, async (c) => {
    const src = sources.find((x) => x.name === c.s.source && x.owns(c.s.id));
    if (!src) return;
    try {
      c.detail = await src.getDetail(c.s.id);
      if (c.detail) c.rel = scoreRelevance({ summary: c.s, detail: c.detail, hitCount: c.hits.size, categories: cats, userKeywords });
    } catch (e) {
      warnings.push(`詳細取得に失敗 (${c.s.id}): ${(e as Error).message}`);
    }
  });

  // 4) ノイズ足切り → 関連度・締切順
  const kept = scored.filter((c) => c.rel.score >= MIN_RELEVANCE);
  kept.sort((a, b) => {
    if (b.rel.score !== a.rel.score) return b.rel.score - a.rel.score;
    const ea = a.s.acceptance_end ? new Date(a.s.acceptance_end).getTime() : Infinity;
    const eb = b.s.acceptance_end ? new Date(b.s.acceptance_end).getTime() : Infinity;
    return ea - eb;
  });

  const results: SearchItem[] = kept.slice(0, limit).map(({ s, detail, rel }) => {
    const end = detail?.acceptance_end ?? s.acceptance_end;
    const start = detail?.acceptance_start ?? s.acceptance_start;
    const max = detail?.subsidy_max_limit ?? s.subsidy_max_limit;
    return {
      id: s.id,
      title: s.title,
      institution_name: detail?.institution_name ?? s.institution_name,
      subsidy_rate: detail?.subsidy_rate ?? null,
      subsidy_max_limit: max,
      subsidy_max_limit_text: formatYen(max),
      acceptance_start: start,
      deadline: end,
      deadline_jst: formatJst(end),
      days_left: end ? daysBetween(now, new Date(end)) : null,
      status: statusOf({ acceptance_start: start, acceptance_end: end }, now),
      target_area: s.target_area,
      target_number_of_employees: s.target_number_of_employees,
      summary: detail ? summarize(detail) : null,
      official_url: detail?.official_url ?? `https://www.jgrants-portal.go.jp/subsidy/${s.id}`,
      relevance: { score: rel.score, categories: rel.categories.map((c) => PRESETS[c].label), matched_keywords: rel.matched_keywords },
      detail_fetched: !!detail,
      source: s.source,
    };
  });

  return {
    query: { keywords, category, region: input.region ?? null, status },
    total_candidates: scored.length,
    filtered_out_as_noise: scored.length - kept.length,
    count: results.length,
    results,
    warnings,
    note:
      "関連度スコアはタイトル・本文・利用目的・業種へのキーワード一致によるルールベース評価です（閾値未満はノイズとして除外）。" +
      "detail_fetched=false の案件は補助率・要約が未取得なので get_subsidy_detail で確認し、ReW との適合は evaluate_rew_fit で判定してください。",
  };
}

export interface DetailOutput {
  id: string;
  name: string | null;
  title: string;
  institution_name: string | null;
  catch_phrase: string | null;
  subsidy_rate: string | null;
  subsidy_max_limit: number | null;
  subsidy_max_limit_text: string;
  target_area: string | null;
  target_number_of_employees: string | null;
  use_purpose: string[];
  industry: string[];
  status: SearchItem["status"];
  acceptance_period: { start_jst: string | null; end_jst: string | null; days_left: number | null };
  rounds: { area: string | null; area_detail: string | null; fiscal_year_round: string | null; start_jst: string | null; end_jst: string | null; project_end_jst: string | null }[];
  overview: string | null;
  eligibility: string | null;
  eligible_expenses: string | null;
  subsidy_rate_detail: string | null;
  application_method: string | null;
  requirements: string | null;
  electronic_application: string | null;
  attachments: SubsidyDetail["attachments"];
  official_url: string | null;
  detail_text_excerpt: string;
  extraction_note: string;
}

export async function getSubsidyDetail(sources: SubsidySource[], id: string, now = new Date(), maxText = 5000): Promise<DetailOutput | null> {
  const d = await fetchDetail(sources, id);
  if (!d) return null;
  return toDetailOutput(d, now, maxText);
}

export async function fetchDetail(sources: SubsidySource[], id: string): Promise<SubsidyDetail | null> {
  const trimmed = id.trim();
  for (const src of sources) {
    if (!src.owns(trimmed)) continue;
    const d = await src.getDetail(trimmed);
    if (d) return d;
  }
  return null;
}

export function toDetailOutput(d: SubsidyDetail, now = new Date(), maxText = 5000): DetailOutput {
  const sec = extractKnownSections(d.detail_text);
  const fallback = truncate(d.detail_text, 600);
  const missing = (["eligibility", "eligible_expenses", "application_method"] as const).filter((k) => !sec[k]);
  return {
    id: d.id,
    name: d.name,
    title: d.title,
    institution_name: d.institution_name,
    catch_phrase: d.catch_phrase,
    subsidy_rate: d.subsidy_rate,
    subsidy_max_limit: d.subsidy_max_limit,
    subsidy_max_limit_text: formatYen(d.subsidy_max_limit),
    target_area: d.target_area,
    target_number_of_employees: d.target_number_of_employees,
    use_purpose: d.use_purpose,
    industry: d.industry,
    status: statusOf(d, now),
    acceptance_period: {
      start_jst: formatJst(d.acceptance_start),
      end_jst: formatJst(d.acceptance_end),
      days_left: d.acceptance_end ? daysBetween(now, new Date(d.acceptance_end)) : null,
    },
    rounds: d.rounds.map((r) => ({
      area: r.target_area,
      area_detail: r.target_area_detail,
      fiscal_year_round: r.fiscal_year_round,
      start_jst: formatJst(r.acceptance_start),
      end_jst: formatJst(r.acceptance_end),
      project_end_jst: formatJst(r.project_end_deadline),
    })),
    overview: sec.overview ?? d.catch_phrase ?? fallback ?? null,
    eligibility: sec.eligibility ?? null,
    eligible_expenses: sec.eligible_expenses ?? null,
    subsidy_rate_detail: sec.subsidy_rate ?? null,
    application_method: sec.application_method ?? (d.request_reception === "有" ? "Jグランツで電子申請（gBizIDプライムが必要）。詳細は公募要領を確認。" : null),
    requirements: sec.requirements ?? null,
    electronic_application: d.request_reception,
    attachments: d.attachments,
    official_url: d.official_url,
    detail_text_excerpt: truncate(d.detail_text, maxText),
    extraction_note: missing.length
      ? `本文の見出しから ${missing.join(", ")} を抽出できませんでした。detail_text_excerpt と公募要領（attachments のファイル名、公式URL）を確認してください。`
      : "見出し（■対象者 等）から抽出しました。正確な要件は公募要領を確認してください。",
  };
}

export interface EvaluateInput {
  subsidy_id?: string;
  subsidy_ids?: string[];
  project_note?: string;
}

export interface EvaluateOutput {
  profile_warning?: string;
  evaluated: number;
  results: FitResult[];
  not_found: string[];
  errors: string[];
  ranking: { id: string; title: string; rank: string; fit_score: number }[];
}

export async function evaluateRewFit(sources: SubsidySource[], profile: RewProfile, input: EvaluateInput, now = new Date()): Promise<EvaluateOutput> {
  const ids = [...new Set([input.subsidy_id, ...(input.subsidy_ids ?? [])].filter((x): x is string => !!x && !!x.trim()).map((x) => x.trim()))];
  const errors: string[] = [];
  if (ids.length > MAX_EVALUATE_BATCH) errors.push(`一度に評価できるのは ${MAX_EVALUATE_BATCH} 件までです。先頭 ${MAX_EVALUATE_BATCH} 件のみ評価しました。`);
  const target = ids.slice(0, MAX_EVALUATE_BATCH);
  const notFound: string[] = [];
  const results: FitResult[] = [];
  await mapLimit(target, 5, async (id) => {
    try {
      const d = await fetchDetail(sources, id);
      if (!d) notFound.push(id);
      else results.push(evaluateFit(d, profile, input.project_note, now));
    } catch (e) {
      errors.push(`${id}: ${(e as Error).message}`);
    }
  });
  results.sort((a, b) => b.fit_score - a.fit_score);
  return {
    evaluated: results.length,
    results,
    not_found: notFound,
    errors,
    ranking: results.map((r) => ({ id: r.subsidy.id, title: r.subsidy.title, rank: r.rank, fit_score: r.fit_score })),
  };
}

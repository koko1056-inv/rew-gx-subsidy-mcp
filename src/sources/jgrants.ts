import type { JsonCache } from "../cache";
import { noCache } from "../cache";
import { htmlToText } from "../html";
import type { SearchParams, SubsidyDetail, SubsidyRound, SubsidySummary } from "../types";
import type { SubsidySource } from "./types";

/**
 * デジタル庁 Jグランツ 公開API（認証不要）
 * 仕様: https://developers.digital.go.jp/documents/jgrants/api/
 *  - 一覧: GET /exp/v1/public/subsidies
 *  - 詳細: GET /exp/v2/public/subsidies/id/{id}（公募回ごとの期間 workflow を含むので v2 を使う）
 */
export const JGRANTS_BASE = "https://api.jgrants-portal.go.jp/exp";

export interface JGrantsOptions {
  fetchFn?: typeof fetch;
  cache?: JsonCache;
  searchTtlSeconds?: number;
  detailTtlSeconds?: number;
  timeoutMs?: number;
}

interface RawListItem {
  id: string;
  name?: string | null;
  title?: string | null;
  target_area_search?: string | null;
  subsidy_max_limit?: number | null;
  acceptance_start_datetime?: string | null;
  acceptance_end_datetime?: string | null;
  target_number_of_employees?: string | null;
  institution_name?: string | null;
}

interface RawFile {
  name?: string | null;
  data?: string;
}

interface RawDetail extends RawListItem {
  subsidy_catch_phrase?: string | null;
  detail?: string | null;
  use_purpose?: string | null;
  industry?: string | null;
  subsidy_rate?: string | null;
  request_reception_presence?: string | null;
  is_enable_multiple_request?: boolean | null;
  front_subsidy_detail_page_url?: string | null;
  granttype?: string | null;
  application_guidelines?: RawFile[] | null;
  outline_of_grant?: RawFile[] | null;
  application_form?: RawFile[] | null;
  workflow?: Array<{
    target_area_search?: string | null;
    target_area_detail?: string | null;
    fiscal_year_round?: string | null;
    acceptance_start_datetime?: string | null;
    acceptance_end_datetime?: string | null;
    project_end_deadline?: string | null;
  }> | null;
}

const ID_RE = /^[A-Za-z0-9]{1,18}$/;

export function splitMulti(v: string | null | undefined): string[] {
  if (!v) return [];
  return v
    .split(/\s*\/\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** "2026-09-30T15:00Z" のような秒なし表記も ISO に正規化 */
export function normalizeDate(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toSummary(r: RawListItem): SubsidySummary {
  return {
    id: r.id,
    name: r.name ?? null,
    title: (r.title ?? "").trim(),
    institution_name: r.institution_name ?? null,
    target_area: r.target_area_search ?? null,
    subsidy_max_limit: typeof r.subsidy_max_limit === "number" && r.subsidy_max_limit > 0 ? r.subsidy_max_limit : null,
    acceptance_start: normalizeDate(r.acceptance_start_datetime),
    acceptance_end: normalizeDate(r.acceptance_end_datetime),
    target_number_of_employees: r.target_number_of_employees ?? null,
    source: "jgrants",
  };
}

const fileNames = (files: RawFile[] | null | undefined) =>
  (files ?? []).map((f) => f?.name ?? "").filter((n): n is string => !!n);

export function toDetail(r: RawDetail): SubsidyDetail {
  const rounds: SubsidyRound[] = (r.workflow ?? []).map((w) => ({
    target_area: w.target_area_search ?? null,
    target_area_detail: w.target_area_detail ?? null,
    fiscal_year_round: w.fiscal_year_round ?? null,
    acceptance_start: normalizeDate(w.acceptance_start_datetime),
    acceptance_end: normalizeDate(w.acceptance_end_datetime),
    project_end_deadline: normalizeDate(w.project_end_deadline),
  }));
  const base = toSummary(r);
  // 一覧に無い期間・地域は workflow から補う（直近の公募回）
  const current = pickCurrentRound(rounds);
  return {
    ...base,
    target_area: base.target_area ?? current?.target_area ?? null,
    acceptance_start: base.acceptance_start ?? current?.acceptance_start ?? null,
    acceptance_end: base.acceptance_end ?? current?.acceptance_end ?? null,
    catch_phrase: r.subsidy_catch_phrase ?? null,
    detail_text: htmlToText(r.detail),
    use_purpose: splitMulti(r.use_purpose),
    industry: splitMulti(r.industry),
    subsidy_rate: r.subsidy_rate ?? null,
    request_reception: r.request_reception_presence ?? null,
    is_enable_multiple_request: r.is_enable_multiple_request ?? null,
    official_url: r.front_subsidy_detail_page_url ?? `https://www.jgrants-portal.go.jp/subsidy/${r.id}`,
    granttype: r.granttype ?? null,
    attachments: {
      application_guidelines: fileNames(r.application_guidelines),
      outline_of_grant: fileNames(r.outline_of_grant),
      application_form: fileNames(r.application_form),
    },
    rounds,
  };
}

/** 現在受付中 → 次に始まる → 最後の回 の優先で公募回を選ぶ */
export function pickCurrentRound(rounds: SubsidyRound[], now = new Date()): SubsidyRound | null {
  if (!rounds.length) return null;
  const t = now.getTime();
  const ts = (v: string | null) => (v ? new Date(v).getTime() : NaN);
  const open = rounds.find((r) => (Number.isNaN(ts(r.acceptance_start)) || ts(r.acceptance_start) <= t) && ts(r.acceptance_end) >= t);
  if (open) return open;
  const upcoming = rounds
    .filter((r) => ts(r.acceptance_start) > t)
    .sort((a, b) => ts(a.acceptance_start) - ts(b.acceptance_start))[0];
  if (upcoming) return upcoming;
  return [...rounds].sort((a, b) => (ts(b.acceptance_end) || 0) - (ts(a.acceptance_end) || 0))[0];
}

export class JGrantsSource implements SubsidySource {
  readonly name = "jgrants";
  private fetchFn: typeof fetch;
  private cache: JsonCache;
  private searchTtl: number;
  private detailTtl: number;
  private timeoutMs: number;

  constructor(opts: JGrantsOptions = {}) {
    this.fetchFn = opts.fetchFn ?? ((input, init) => fetch(input, init));
    this.cache = opts.cache ?? noCache;
    this.searchTtl = opts.searchTtlSeconds ?? 10800;
    this.detailTtl = opts.detailTtlSeconds ?? 21600;
    this.timeoutMs = opts.timeoutMs ?? 10000;
  }

  owns(id: string): boolean {
    return ID_RE.test(id);
  }

  async search(p: SearchParams): Promise<SubsidySummary[]> {
    const keyword = p.keyword.replace(/\s+/g, "");
    if (keyword.length < 2 || keyword.length > 255) return [];
    const qs = new URLSearchParams({
      keyword,
      sort: "created_date",
      order: "DESC",
      acceptance: p.openOnly ? "1" : "0",
    });
    if (p.usePurpose) qs.set("use_purpose", p.usePurpose);
    if (p.industry) qs.set("industry", p.industry);
    if (p.targetArea) qs.set("target_area_search", p.targetArea);
    const url = `${JGRANTS_BASE}/v1/public/subsidies?${qs.toString()}`;
    const cacheKey = `jg:list:${qs.toString()}`;
    const cached = await this.cache.get<SubsidySummary[]>(cacheKey);
    if (cached) return cached;
    const json = await this.getJson<{ result?: RawListItem[] }>(url);
    const items = (json?.result ?? []).filter((r) => r && r.id).map(toSummary);
    await this.cache.put(cacheKey, items, this.searchTtl);
    return items;
  }

  async getDetail(id: string): Promise<SubsidyDetail | null> {
    if (!this.owns(id)) return null;
    const cacheKey = `jg:detail:${id}`;
    const cached = await this.cache.get<SubsidyDetail>(cacheKey);
    if (cached) return cached;
    const json = await this.getJson<{ result?: RawDetail[] }>(`${JGRANTS_BASE}/v2/public/subsidies/id/${encodeURIComponent(id)}`, true);
    const raw = json?.result?.[0];
    if (!raw) return null;
    const detail = toDetail(raw);
    await this.cache.put(cacheKey, detail, this.detailTtl);
    return detail;
  }

  private async getJson<T>(url: string, allowNotFound = false): Promise<T | null> {
    const res = await this.fetchFn(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (allowNotFound && (res.status === 404 || res.status === 400)) return null;
    if (!res.ok) {
      throw new Error(`Jグランツ API エラー: HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }
}

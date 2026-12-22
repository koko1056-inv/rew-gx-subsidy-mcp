import { CATEGORIES, PRESETS, type Category } from "./keywords";
import type { SubsidyDetail, SubsidySummary } from "./types";

/** 全角英数→半角、英字小文字化（表記ゆれ吸収） */
export function normalize(s: string): string {
  return s
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[－―‐−]/g, "-")
    .toLowerCase();
}

/**
 * text に word が含まれるか（表記ゆれ吸収）。
 * 英数字のみの短い語（AI, GX, EV など）は英単語の一部（mail, level 等）に誤一致しないよう境界を要求する。
 */
export function containsWord(text: string, word: string): boolean {
  const t = normalize(text);
  const w = normalize(word);
  if (!/^[a-z0-9]+$/.test(w)) return t.includes(w);
  let i = t.indexOf(w);
  while (i !== -1) {
    const before = t[i - 1];
    const after = t[i + w.length];
    if (!(before && /[a-z]/.test(before)) && !(after && /[a-z]/.test(after))) return true;
    i = t.indexOf(w, i + 1);
  }
  return false;
}

export interface RelevanceResult {
  score: number;
  categories: Category[];
  matched_keywords: string[];
  reasons: string[];
}

export interface RelevanceInput {
  summary: SubsidySummary;
  detail?: SubsidyDetail | null;
  /** この案件がヒットした検索語の数 */
  hitCount: number;
  categories: Category[];
  userKeywords: string[];
}

/**
 * 関連度スコア（ルールベース）。
 *  - タイトルに strong 語: +5（1カテゴリにつき最大 +8）
 *  - タイトルに weak 語: +2
 *  - 本文・キャッチコピーに strong 語: +1/語（カテゴリ毎最大 +3）
 *  - use_purpose 一致: +2 / industry 一致（業種を絞った公募のみ）: +2
 *  - ユーザー指定語: タイトル +6 / 本文 +2
 *  - 複数の検索語でヒット: +1/語（最大 +2）
 *  - 複数カテゴリ検索時はカテゴリ重み（林業・木材 1.5 / GX 1.0 / DX 0.8 / サステナ 0.7）を掛ける
 * Jグランツの keyword 検索は本文も対象でノイズが多いので、閾値未満は足切りする。
 */
export function scoreRelevance(input: RelevanceInput): RelevanceResult {
  const { summary, detail, hitCount, userKeywords } = input;
  const cats = input.categories.length ? input.categories : CATEGORIES;
  const title = summary.title ?? "";
  const body = detail ? `${detail.catch_phrase ?? ""}\n${detail.detail_text}` : "";
  let score = 0;
  const matched = new Set<string>();
  const reasons: string[] = [];
  const matchedCats = new Set<Category>();

  for (const c of cats) {
    const p = PRESETS[c];
    let titlePts = 0;
    for (const w of p.strong) if (containsWord(title, w)) { titlePts += 5; matched.add(w); }
    for (const w of p.weak) if (containsWord(title, w)) { titlePts += 2; matched.add(w); }
    titlePts = Math.min(titlePts, 8);
    let bodyPts = 0;
    if (body) {
      for (const w of p.strong) if (!containsWord(title, w) && containsWord(body, w)) { bodyPts += 1; matched.add(w); }
      bodyPts = Math.min(bodyPts, 3);
    }
    let metaPts = 0;
    if (detail) {
      if (p.usePurpose?.some((u) => detail.use_purpose.includes(u))) metaPts += 2;
      // 全業種を列挙した公募が多いので、業種を絞っている（5業種以下）場合のみ加点
      if (detail.industry.length > 0 && detail.industry.length <= 5 && p.industry?.some((i) => detail.industry.includes(i))) metaPts += 2;
    }
    // 複数カテゴリ評価時は ReW 中核領域（林業・木材）を重く
    const w = cats.length > 1 ? p.weight : 1;
    const pts = Math.round((titlePts + bodyPts + metaPts) * w * 10) / 10;
    if (titlePts > 0 || bodyPts >= 2 || (bodyPts >= 1 && metaPts > 0)) matchedCats.add(c);
    if (pts > 0) reasons.push(`${p.label}: タイトル+${titlePts} 本文+${bodyPts} 属性+${metaPts}${w !== 1 ? ` ×${w}` : ""}`);
    score += pts;
  }

  for (const k of userKeywords) {
    if (containsWord(title, k)) { score += 6; matched.add(k); reasons.push(`指定語「${k}」がタイトルに一致 +6`); }
    else if (body && containsWord(body, k)) { score += 2; matched.add(k); reasons.push(`指定語「${k}」が本文に一致 +2`); }
  }

  const multi = Math.min(Math.max(hitCount - 1, 0), 2);
  if (multi) { score += multi; reasons.push(`複数の検索語でヒット +${multi}`); }

  score = Math.round(score * 10) / 10;
  return { score, categories: [...matchedCats], matched_keywords: [...matched], reasons };
}

/** 足切り閾値。タイトル一致(5) または 本文/属性の複数一致 が無いものはノイズ扱い */
export const MIN_RELEVANCE = 3;

import { areaMatches, isNationwide, normalizePrefecture } from "./region";
import { containsWord, normalize } from "./relevance";
import { COMPANY_FIELD_LABELS, unsetCompanyFields, type RewProfile } from "./rew-profile";
import { pickCurrentRound } from "./sources/jgrants";
import type { SubsidyDetail } from "./types";
import { daysBetween, formatJst, formatYen } from "./util";

export type HurdleStatus = "問題なし" | "要確認" | "不適合の可能性";

export interface Hurdle {
  item: string;
  status: HurdleStatus;
  severity: "high" | "medium" | "low";
  detail: string;
  evidence?: string;
}

export interface FitResult {
  subsidy: {
    id: string;
    title: string;
    institution_name: string | null;
    official_url: string | null;
  };
  fit_score: number;
  rank: "S" | "A" | "B" | "C" | "D";
  rank_reason: string;
  score_breakdown: { item: string; points: number; reason: string }[];
  domain_match: {
    matched: { domain: string; label: string; keywords: string[]; where: ("タイトル" | "本文" | "利用目的")[] }[];
    /** 本文に1語だけ出現した領域（一致には数えない。文脈確認用） */
    weak_signals: { domain: string; label: string; keywords: string[] }[];
    unmatched_domains: string[];
  };
  deadline: {
    acceptance_start: string | null;
    acceptance_end: string | null;
    acceptance_end_jst: string | null;
    days_left: number | null;
    category: "締切済" | "至急" | "短い" | "標準" | "余裕" | "公募予定" | "不明";
    note: string;
  };
  amount: {
    subsidy_max_limit: number | null;
    subsidy_max_limit_text: string;
    subsidy_rate: string | null;
    scale: "不明" | "小規模(〜100万円)" | "中規模(〜1,000万円)" | "大規模(〜1億円)" | "特大(1億円〜)";
  };
  project_note_alignment: null | {
    note_domains: string[];
    overlapping_domains: string[];
    note_terms_found_in_subsidy: string[];
  };
  hurdles: Hurdle[];
  unresolved_requirements: string[];
  next_actions: string[];
  evaluation_criteria: string;
  caller_guidance: string;
}

interface Pattern {
  item: string;
  re: RegExp;
  severity: Hurdle["severity"];
  detail: string;
  /** 該当プロフィール項目が確定していれば判定に使う */
  check?: (p: RewProfile) => HurdleStatus | null;
}

/** 公募要領・本文からハードルになりやすい要件を拾うパターン */
const REQUIREMENT_PATTERNS: Pattern[] = [
  {
    item: "申請者が自治体・団体等に限定されている可能性",
    re: /(地方公共団体|市町村|都道府県|森林組合|協議会|一般社団法人|公益財団法人|NPO法人|特定非営利活動法人)(が|のみ|に限る|等が実施)/,
    severity: "high",
    detail: "申請主体が自治体・組合・団体等に限られる公募の可能性。民間企業(ReW)が直接申請できるか、または連携・受託で関われるかを確認。",
  },
  {
    item: "申請者区分（森林所有者・林業経営体・農業者等）",
    re: /(森林所有者|林業経営体|林業事業体|認定林業事業体|農業者|農林漁業者|素材生産業者|製材業者)/,
    severity: "medium",
    detail: "対象者が森林所有者・林業経営体・製材業者などに限定される場合がある。ReW の該当性または連携先の要否を確認。",
  },
  {
    item: "中小企業・小規模事業者要件",
    re: /(中小企業者?|小規模事業者|中小事業者)/,
    severity: "medium",
    detail: "中小企業基本法等の定義に該当する必要がある可能性。",
    check: (p) => (p.company.is_sme === null ? null : p.company.is_sme ? "問題なし" : "不適合の可能性"),
  },
  {
    item: "資本金要件",
    re: /資本金/,
    severity: "medium",
    detail: "資本金の上限・下限が定められている可能性。",
  },
  {
    item: "地域内の事業所・本店所在要件",
    re: /(市|町|村|区|県|府|都|道)内に(本社|本店|事業所|主たる事務所|住所|営業所)/,
    severity: "high",
    detail: "対象地域内に本店・事業所があることが要件の可能性。",
  },
  {
    item: "設立年数・創業時期の要件",
    re: /(設立|創業|開業)(後|から)?[^。\n]{0,10}(年|か月|ヶ月)/,
    severity: "low",
    detail: "設立・創業からの年数で対象が限られる可能性。",
  },
  {
    item: "共同申請・コンソーシアム要件",
    re: /(共同申請|共同提案|共同事業体|コンソーシアム|連携体|共同体)/,
    severity: "medium",
    detail: "複数者での申請が前提の可能性。連携先（自治体・森林組合・大学・メーカー等）の確保が必要。",
  },
  {
    item: "交付決定前の着手（発注・契約）不可",
    re: /(交付決定(前|日より前|以前)|事前着手)/,
    severity: "medium",
    detail: "交付決定前に契約・発注した経費は対象外になるのが一般的。スケジュールに注意。",
  },
  {
    item: "賃上げ・給与支給要件",
    re: /(賃上げ|給与支給総額|事業場内最低賃金)/,
    severity: "medium",
    detail: "賃上げ計画の策定・達成が要件/加点の可能性（未達時の返還リスクも確認）。",
  },
  {
    item: "計画認定・事前登録の要件",
    re: /(経営革新計画|事業継続力強化計画|先端設備等導入計画|認定(を受けた|事業者)|事前登録|事前相談|事前申請)/,
    severity: "medium",
    detail: "事前の計画認定・登録・相談が必要な可能性（リードタイムに注意）。",
  },
  {
    item: "gBizIDプライム（電子申請）",
    re: /(gBizID|ＧビズＩＤ|GビズID|gビズID|Ｇビズid)/i,
    severity: "low",
    detail: "Jグランツ電子申請には gBizID プライムが必要（取得に数週間かかる場合あり）。",
    check: (p) => (p.company.has_gbizid_prime === null ? null : p.company.has_gbizid_prime ? "問題なし" : "要確認"),
  },
];

function snippet(text: string, re: RegExp, radius = 45): string | undefined {
  const m = re.exec(text);
  if (!m) return undefined;
  const s = Math.max(0, m.index - radius);
  const e = Math.min(text.length, m.index + m[0].length + radius);
  return (s > 0 ? "…" : "") + text.slice(s, e).replace(/\n+/g, " ") + (e < text.length ? "…" : "");
}

function parseEmployeeLimit(s: string | null): number | null {
  if (!s) return null;
  const m = normalize(s).match(/(\d[\d,]*)\s*(名|人)以下/);
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

/** メモから照合語を抽出（漢字列・カタカナ列・英数字列に分割。助詞などで自然に区切られる） */
const NOTE_TERM_RE = /[一-龠々〆ヵヶ]{2,}|[ァ-ヴー]{2,}|[A-Za-z0-9Ａ-Ｚａ-ｚ０-９][A-Za-z0-9Ａ-Ｚａ-ｚ０-９\-]+/g;

export function evaluateFit(d: SubsidyDetail, profile: RewProfile, projectNote?: string | null, now = new Date()): FitResult {
  const breakdown: FitResult["score_breakdown"] = [];
  const titleText = `${d.title}\n${d.catch_phrase ?? ""}`;
  const bodyText = d.detail_text;
  const purposeText = d.use_purpose.join(" ");

  // ---- 1. 領域一致 ----
  const matched: FitResult["domain_match"]["matched"] = [];
  const weak: FitResult["domain_match"]["weak_signals"] = [];
  let domainPts = 0;
  for (const dom of profile.domains) {
    const kws = new Set<string>();
    const where = new Set<"タイトル" | "本文" | "利用目的">();
    for (const k of dom.keywords) {
      if (containsWord(titleText, k)) { kws.add(k); where.add("タイトル"); }
      if (containsWord(bodyText, k)) { kws.add(k); where.add("本文"); }
      if (containsWord(purposeText, k)) { kws.add(k); where.add("利用目的"); }
    }
    if (!kws.size) continue;
    // 本文に1語だけ出現（業種一覧の「農業、林業」等）は弱いシグナル扱いで一致に数えない
    if (where.has("タイトル") || where.has("利用目的") || kws.size >= 2) {
      matched.push({ domain: dom.id, label: dom.label, keywords: [...kws], where: [...where] });
      domainPts += where.has("タイトル") ? dom.weight * 5 : Math.min(kws.size, 3) * dom.weight;
    } else {
      weak.push({ domain: dom.id, label: dom.label, keywords: [...kws] });
    }
  }
  domainPts = Math.min(domainPts, 40);
  breakdown.push({
    item: "領域一致",
    points: domainPts,
    reason: matched.length ? `一致領域: ${matched.map((m) => `${m.label}(${m.keywords.slice(0, 4).join("・")}/${m.where.join("・")})`).join("、")}` : "ReW の事業領域キーワードに一致なし",
  });

  // ---- 2. 締切余裕度 ----
  const round = pickCurrentRound(d.rounds, now);
  const start = round?.acceptance_start ?? d.acceptance_start;
  const end = round?.acceptance_end ?? d.acceptance_end;
  const daysLeft = end ? daysBetween(now, new Date(end)) : null;
  let category: FitResult["deadline"]["category"] = "不明";
  let note = "締切日が取得できません。公式ページで確認してください。";
  let dlPts = 5;
  if (start && new Date(start).getTime() > now.getTime()) {
    const until = daysBetween(now, new Date(start));
    category = "公募予定";
    note = `公募開始まで約${until}日（${formatJst(start)} 開始予定）。準備期間を確保しやすい。`;
    dlPts = 12;
  } else if (daysLeft !== null) {
    if (daysLeft < 0) { category = "締切済"; note = "現在の公募回は締切済み。次回公募の有無を確認。"; dlPts = 0; }
    else if (daysLeft <= 7) { category = "至急"; note = `残り${daysLeft}日。書類が揃っていなければ今回は見送りも検討。`; dlPts = 3; }
    else if (daysLeft <= profile.min_prep_days) { category = "短い"; note = `残り${daysLeft}日（目安の準備期間 ${profile.min_prep_days}日 以下）。`; dlPts = 8; }
    else if (daysLeft <= 60) { category = "標準"; note = `残り${daysLeft}日。`; dlPts = 15; }
    else { category = "余裕"; note = `残り${daysLeft}日。`; dlPts = 15; }
  }
  breakdown.push({ item: "締切余裕度", points: dlPts, reason: `${category}: ${note}` });

  // ---- 3. 金額規模 ----
  const max = d.subsidy_max_limit;
  let scale: FitResult["amount"]["scale"] = "不明";
  let amtPts = 5;
  if (max) {
    if (max < 1_000_000) { scale = "小規模(〜100万円)"; amtPts = 5; }
    else if (max < 10_000_000) { scale = "中規模(〜1,000万円)"; amtPts = 10; }
    else if (max < 100_000_000) { scale = "大規模(〜1億円)"; amtPts = 15; }
    else { scale = "特大(1億円〜)"; amtPts = 15; }
  }
  breakdown.push({ item: "金額規模", points: amtPts, reason: `上限 ${formatYen(max)}（${scale}）` });

  // ---- 4. 利用目的 ----
  const purposeHit = d.use_purpose.filter((u) => profile.preferred_use_purposes.includes(u));
  const purposePts = purposeHit.length ? 10 : 0;
  breakdown.push({ item: "利用目的の一致", points: purposePts, reason: purposeHit.length ? purposeHit.join("、") : `一致なし（${d.use_purpose.join("、") || "未設定"}）` });

  // ---- 5. 検討中の取り組み(project_note)との一致 ----
  let noteAlign: FitResult["project_note_alignment"] = null;
  let notePts = 0;
  if (projectNote && projectNote.trim()) {
    const noteDomains = profile.domains.filter((dom) => dom.keywords.some((k) => containsWord(projectNote, k))).map((x) => x.id);
    const overlap = noteDomains.filter((id) => matched.some((m) => m.domain === id));
    const full = `${titleText}\n${bodyText}\n${purposeText}`;
    const terms = [...new Set(projectNote.match(NOTE_TERM_RE) ?? [])].slice(0, 40);
    const termsFound = terms.filter((t) => containsWord(full, t));
    notePts = Math.min(overlap.length * 5 + Math.min(termsFound.length, 3) * 2, 10);
    noteAlign = {
      note_domains: noteDomains,
      overlapping_domains: overlap,
      note_terms_found_in_subsidy: termsFound,
    };
    breakdown.push({ item: "検討中の取り組みとの一致", points: notePts, reason: `重なる領域: ${overlap.join(", ") || "なし"} / 本文中に見つかった語: ${termsFound.slice(0, 8).join("・") || "なし"}` });
  }

  // ---- 6. ハードル ----
  const hurdles: Hurdle[] = [];
  const unresolved = new Set<string>();

  // 従業員数
  const empLimit = parseEmployeeLimit(d.target_number_of_employees);
  if (d.target_number_of_employees && d.target_number_of_employees !== "従業員数の制約なし") {
    if (profile.company.employees === null) {
      hurdles.push({ item: "従業員数制約", status: "要確認", severity: "medium", detail: `対象: ${d.target_number_of_employees}。ReW の従業員数が未設定。` });
      unresolved.add(`従業員数が「${d.target_number_of_employees}」の条件を満たすか（プロフィール未設定）`);
    } else if (empLimit !== null) {
      const ok = profile.company.employees <= empLimit;
      hurdles.push({ item: "従業員数制約", status: ok ? "問題なし" : "不適合の可能性", severity: "high", detail: `対象: ${d.target_number_of_employees} / ReW: ${profile.company.employees}名` });
    } else {
      hurdles.push({ item: "従業員数制約", status: "要確認", severity: "low", detail: `対象: ${d.target_number_of_employees}` });
    }
  }

  // 地域
  const area = round?.target_area ?? d.target_area;
  if (area && !isNationwide(area)) {
    const pref = profile.company.location_prefecture;
    if (!pref) {
      hurdles.push({ item: "地域制約", status: "要確認", severity: "high", detail: `対象地域: ${area}${round?.target_area_detail ? `（${round.target_area_detail}）` : ""}。ReW の所在地が未設定。` });
      unresolved.add(`対象地域「${area}」に本店・事業所があるか（所在地が未設定）`);
    } else {
      const ok = areaMatches(area, normalizePrefecture(pref));
      hurdles.push({ item: "地域制約", status: ok ? "要確認" : "不適合の可能性", severity: "high", detail: `対象地域: ${area} / ReW 所在地: ${pref}${ok ? "（都道府県は一致。市区町村単位の要件は要確認）" : ""}` });
      if (ok) unresolved.add(`対象地域「${area}」の市区町村単位の所在要件`);
    }
  }

  // 業種
  if (d.industry.length > 0 && d.industry.length <= 8) {
    if (profile.company.industries.length === 0) {
      hurdles.push({ item: "業種制約", status: "要確認", severity: "medium", detail: `対象業種: ${d.industry.join("、")}。ReW の主たる業種が未設定。` });
      unresolved.add(`主たる業種が対象業種（${d.industry.join("、")}）に該当するか`);
    } else {
      const ok = d.industry.some((i) => profile.company.industries.includes(i));
      hurdles.push({ item: "業種制約", status: ok ? "問題なし" : "不適合の可能性", severity: "high", detail: `対象業種: ${d.industry.join("、")} / ReW: ${profile.company.industries.join("、")}` });
    }
  }

  // 本文中の要件パターン
  for (const p of REQUIREMENT_PATTERNS) {
    if (!p.re.test(bodyText)) continue;
    const checked = p.check?.(profile) ?? null;
    const status: HurdleStatus = checked ?? "要確認";
    hurdles.push({ item: p.item, status, severity: p.severity, detail: p.detail, evidence: snippet(bodyText, p.re) });
    if (status === "要確認") unresolved.add(p.item);
  }

  // 電子申請
  if (d.request_reception === "無") {
    hurdles.push({ item: "Jグランツ電子申請なし", status: "要確認", severity: "low", detail: "Jグランツでの電子申請受付なし。申請方法（郵送・窓口・別システム）を公式ページで確認。" });
  }

  let penalty = 0;
  for (const h of hurdles) {
    if (h.status === "不適合の可能性") penalty += h.severity === "high" ? 25 : 15;
    else if (h.status === "要確認") penalty += h.severity === "high" ? 5 : h.severity === "medium" ? 3 : 1;
  }
  penalty = Math.min(penalty, 40);
  breakdown.push({ item: "ハードル減点", points: -penalty, reason: hurdles.filter((h) => h.status !== "問題なし").map((h) => `${h.item}(${h.status})`).join("、") || "なし" });

  // プロフィール未設定で判定できない項目
  const unset = unsetCompanyFields(profile).filter((k) => k !== "name");
  if (unset.length) unresolved.add(`ReW プロフィール未設定: ${unset.map((k) => COMPANY_FIELD_LABELS[k]).join("、")}（REW_PROFILE_JSON で設定すると自動判定されます）`);
  unresolved.add("最新の公募要領で対象者・対象経費・補助率・申請要件を確認");

  // ---- スコア・ランク ----
  const raw = domainPts + dlPts + amtPts + purposePts + notePts - penalty;
  // project_note が無い場合は満点 90 → 100 に正規化
  const maxRaw = projectNote && projectNote.trim() ? 90 : 80;
  let fit = Math.round(Math.max(0, Math.min(100, (raw / maxRaw) * 100)));
  if (category === "締切済") fit = Math.min(fit, 20);
  if (matched.length === 0) fit = Math.min(fit, 30);
  const rank: FitResult["rank"] = fit >= 80 ? "S" : fit >= 65 ? "A" : fit >= 50 ? "B" : fit >= 35 ? "C" : "D";
  const rankReason = [
    matched.length ? `領域一致 ${matched.length}件（${matched.map((m) => m.label).join("・")}）` : "ReW 領域との一致なし（上限30点）",
    `締切: ${category}`,
    `上限額: ${formatYen(max)}`,
    hurdles.some((h) => h.status === "不適合の可能性") ? "不適合の可能性がある要件あり" : `要確認 ${hurdles.filter((h) => h.status === "要確認").length}件`,
  ].join(" / ");

  // ---- 次のアクション ----
  const actions: string[] = [];
  if (category === "締切済") actions.push("今回は締切済み。実施機関に次回公募の予定を問い合わせる／Jグランツで同名の次年度公募をウォッチ");
  if (category === "至急" || category === "短い") actions.push(`締切 ${formatJst(end)} から逆算して申請書類の準備スケジュールを即日確定`);
  if (category === "公募予定") actions.push(`公募開始（${formatJst(start)}）までに事業計画の骨子と見積を準備`);
  const files = [...d.attachments.application_guidelines, ...d.attachments.outline_of_grant];
  actions.push(files.length ? `公募要領・概要資料を確認: ${files.slice(0, 3).join("、")}（get_subsidy_detail / 公式ページから取得）` : `公式ページで公募要領を確認: ${d.official_url ?? "（URL不明）"}`);
  if (hurdles.some((h) => h.item.includes("自治体") || h.item.includes("共同"))) actions.push("申請主体・連携先（自治体・森林組合・大学・製材所など）を洗い出し、共同申請や受託での参画可否を確認");
  if (hurdles.some((h) => h.status !== "問題なし" && (h.item.includes("地域") || h.item.includes("従業員") || h.item.includes("業種") || h.item.includes("中小企業")))) actions.push("実施機関（" + (d.institution_name ?? "公式窓口") + "）に対象者要件を事前相談で確認");
  if (d.request_reception !== "無" && profile.company.has_gbizid_prime !== true) actions.push("gBizID プライムの取得状況を確認（未取得なら早めに申請）");
  if (matched.length) actions.push(`ReW の ${matched.map((m) => m.label).join("・")} の取り組みとして事業計画の論点（目的・成果指標・経費内訳）を整理`);
  if (unset.length) actions.push("REW_PROFILE_JSON に所在地・従業員数・資本金などを設定して判定精度を上げる");

  return {
    subsidy: { id: d.id, title: d.title, institution_name: d.institution_name, official_url: d.official_url },
    fit_score: fit,
    rank,
    rank_reason: rankReason,
    score_breakdown: breakdown,
    domain_match: {
      matched,
      weak_signals: weak,
      unmatched_domains: profile.domains.filter((dom) => !matched.some((m) => m.domain === dom.id)).map((dom) => dom.label),
    },
    deadline: { acceptance_start: start ?? null, acceptance_end: end ?? null, acceptance_end_jst: end ? formatJst(end) : null, days_left: daysLeft, category, note },
    amount: { subsidy_max_limit: max, subsidy_max_limit_text: formatYen(max), subsidy_rate: d.subsidy_rate, scale },
    project_note_alignment: noteAlign,
    hurdles,
    unresolved_requirements: [...unresolved],
    next_actions: actions,
    evaluation_criteria: EVALUATION_CRITERIA,
    caller_guidance: CALLER_GUIDANCE,
  };
}

export const EVALUATION_CRITERIA = [
  "fit_score(0-100) = 領域一致(最大40) + 締切余裕度(最大15) + 金額規模(最大15) + 利用目的一致(10) + 検討中の取り組みとの一致(最大10, project_note 指定時のみ) − ハードル減点(最大40) を満点で正規化。",
  "領域一致: タイトル一致は重み×5点、本文のみの一致は一致語数(最大3)×重み。本文に1語だけの出現は weak_signals として返し加点しない。",
  "締切: 余裕/標準=15, 公募予定=12, 短い(準備日数目安以下)=8, 至急(7日以内)=3, 締切済=0(スコア上限20), 不明=5。",
  "ハードル: 不適合の可能性 high=-25/medium=-15、要確認 high=-5/medium=-3/low=-1。",
  "ReW 領域と一致しない場合はスコア上限30。ランク S≥80, A≥65, B≥50, C≥35, それ未満 D。",
  "ルールベースの一次判定であり、本文の文脈（例: 対象者の限定、除外規定）は読み取れていない場合がある。",
].join("\n");

export const CALLER_GUIDANCE =
  "この結果はルールベースの一次スクリーニングです。呼び出し元AIは hurdles の evidence と get_subsidy_detail の本文を読み、" +
  "(1) ReW が申請主体になれるか（直接/共同/受託）、(2) 対象経費に ReW の想定経費が入るか、(3) unresolved_requirements のうち致命的なもの、" +
  "を判断したうえで最終的な推奨度と理由を述べてください。登記情報など未設定の項目は推測で埋めず、確認事項としてユーザーに提示してください。";

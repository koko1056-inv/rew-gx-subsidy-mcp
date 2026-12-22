/**
 * ReW プロフィール（適合判定の基準）
 *
 * ■ 方針
 *   確実に分かっている事業領域だけをデフォルトにしています。
 *   資本金・従業員数・所在地・設立年などの登記情報は推測で埋めず null（＝未設定）にしており、
 *   evaluate_rew_fit では null の項目を「確認すべき未確定要件」として返します。
 *
 * ■ カスタマイズ方法（どちらか）
 *   1) このファイルの DEFAULT_REW_PROFILE を直接編集して再デプロイ
 *   2) 環境変数 / シークレット REW_PROFILE_JSON に部分 JSON を入れる（デフォルトにマージ）
 *        npx wrangler secret put REW_PROFILE_JSON
 *        例: {"company":{"location_prefecture":"東京都","employees":12,"capital_jpy":10000000,"is_sme":true}}
 *      配列（domains など）は丸ごと置き換え、オブジェクト（company）はキー単位でマージします。
 */

export interface RewDomain {
  /** 領域 ID */
  id: string;
  label: string;
  /** 補助金のタイトル・本文と照合するキーワード */
  keywords: string[];
  /** 適合スコアでの重み（1〜3） */
  weight: number;
}

export interface RewCompany {
  name: string;
  /** 本店所在地の都道府県（未確認なら null） */
  location_prefecture: string | null;
  /** 市区町村（未確認なら null） */
  location_city: string | null;
  /** 従業員数（未確認なら null） */
  employees: number | null;
  /** 資本金・円（未確認なら null） */
  capital_jpy: number | null;
  /** 設立年（未確認なら null） */
  established_year: number | null;
  /** 法人格（例: 株式会社。未確認なら null） */
  legal_form: string | null;
  /** 中小企業基本法上の中小企業に該当するか（未確認なら null） */
  is_sme: boolean | null;
  /** gBizID プライム取得済みか（Jグランツ電子申請に必要。未確認なら null） */
  has_gbizid_prime: boolean | null;
  /** 日本標準産業分類での主な業種（Jグランツ industry 値。未確認なら空配列） */
  industries: string[];
}

export interface RewProfile {
  company: RewCompany;
  /** 事業領域（確実に分かっている軸） */
  domains: RewDomain[];
  /** 活動国 */
  countries: string[];
  /** 好ましい use_purpose（Jグランツ） */
  preferred_use_purposes: string[];
  /** 締切までの最低準備日数の目安 */
  min_prep_days: number;
}

export const DEFAULT_REW_PROFILE: RewProfile = {
  company: {
    name: "ReW",
    location_prefecture: null,
    location_city: null,
    employees: null,
    capital_jpy: null,
    established_year: null,
    legal_form: null,
    is_sme: null,
    has_gbizid_prime: null,
    industries: [],
  },
  domains: [
    { id: "timber", label: "木材・木造・木材利用", weight: 3, keywords: ["木材", "木造", "CLT", "県産材", "地域材", "国産材", "木質", "製材", "集成材", "木製", "木づかい", "木質化", "合板"] },
    { id: "forestry", label: "林業・森林", weight: 3, keywords: ["林業", "森林", "間伐", "造林", "林道", "森林環境", "山林", "林産", "再造林", "スマート林業", "森林経営"] },
    { id: "gx", label: "GX・脱炭素", weight: 3, keywords: ["GX", "脱炭素", "カーボンニュートラル", "温室効果ガス", "CO2", "二酸化炭素", "J-クレジット", "カーボンクレジット", "ゼロカーボン", "省エネ", "再エネ", "再生可能エネルギー", "バイオマス", "グリーントランスフォーメーション"] },
    { id: "ai_dx_primary", label: "AI/DX・一次産業の社会実装", weight: 2, keywords: ["AI", "人工知能", "DX", "デジタル", "IoT", "ドローン", "一次産業", "スマート農業", "スマート林業", "社会実装", "実証", "リモートセンシング", "データ活用"] },
    { id: "disaster_public_wood", label: "防災・公共での木材活用", weight: 2, keywords: ["防災", "減災", "国土強靱化", "災害", "仮設住宅", "避難所", "公共建築", "公共施設", "木造公共"] },
  ],
  countries: ["日本"],
  preferred_use_purposes: ["エコ・SDGs活動支援がほしい", "研究開発・実証事業を行いたい", "設備整備・IT導入をしたい"],
  min_prep_days: 21,
};

/** 未設定（null / 空配列）の会社情報項目と、その日本語ラベル */
export const COMPANY_FIELD_LABELS: Record<keyof RewCompany, string> = {
  name: "会社名",
  location_prefecture: "本店所在地（都道府県）",
  location_city: "本店所在地（市区町村）",
  employees: "従業員数",
  capital_jpy: "資本金",
  established_year: "設立年",
  legal_form: "法人格",
  is_sme: "中小企業該当性",
  has_gbizid_prime: "gBizIDプライム取得有無",
  industries: "主たる業種（産業分類）",
};

export function unsetCompanyFields(p: RewProfile): (keyof RewCompany)[] {
  return (Object.keys(p.company) as (keyof RewCompany)[]).filter((k) => {
    const v = p.company[k];
    return v === null || v === undefined || (Array.isArray(v) && v.length === 0);
  });
}

/** REW_PROFILE_JSON をデフォルトにマージ。不正な JSON は無視してデフォルトを使う */
export function loadRewProfile(json?: string | null): { profile: RewProfile; warning?: string } {
  const base = structuredClone(DEFAULT_REW_PROFILE);
  if (!json || !json.trim()) return { profile: base };
  try {
    const o = JSON.parse(json) as Partial<RewProfile> & { company?: Partial<RewCompany> };
    if (!o || typeof o !== "object") throw new Error("not an object");
    const profile: RewProfile = {
      ...base,
      ...(o as Partial<RewProfile>),
      company: { ...base.company, ...(o.company ?? {}) },
    };
    if (!Array.isArray(profile.domains) || profile.domains.length === 0) profile.domains = base.domains;
    return { profile };
  } catch (e) {
    return { profile: base, warning: `REW_PROFILE_JSON を解析できなかったためデフォルトを使用しました（${(e as Error).message}）` };
  }
}

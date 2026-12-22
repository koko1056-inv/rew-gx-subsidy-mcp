/**
 * カテゴリ別プリセットキーワード（Jグランツ keyword はスペース不可・2文字以上）。
 *
 * - query: API に投げる検索語（サブリクエスト数節約のため、カテゴリあたり少数に絞る）
 * - strong: タイトルに含まれていれば強く関連とみなす語
 * - weak  : 補助的に関連とみなす語（本文・タイトル）
 */
export type Category = "forestry" | "timber" | "gx" | "sustainability" | "dx";
export const CATEGORIES: Category[] = ["forestry", "timber", "gx", "sustainability", "dx"];

export interface CategoryPreset {
  label: string;
  query: string[];
  strong: string[];
  weak: string[];
  /** Jグランツ use_purpose 値で一致すると加点 */
  usePurpose?: string[];
  /** Jグランツ industry 値で一致すると加点 */
  industry?: string[];
  /** category=all のときの重み（ReW の中核領域ほど大きい） */
  weight: number;
}

export const PRESETS: Record<Category, CategoryPreset> = {
  forestry: {
    label: "林業・森林",
    weight: 1.5,
    query: ["林業", "森林", "森林環境", "間伐"],
    strong: ["林業", "森林", "間伐", "造林", "林道", "森林環境", "山林", "林地", "治山", "里山", "林産", "竹林", "森林経営"],
    weak: ["森づくり", "林野", "伐採", "植林", "再造林", "苗木", "獣害", "林業機械", "スマート林業"],
    industry: ["農業、林業"],
  },
  timber: {
    label: "木材・木造",
    weight: 1.5,
    query: ["木材", "木造", "CLT", "県産材"],
    strong: ["木材", "木造", "CLT", "県産材", "地域材", "国産材", "木質", "製材", "集成材", "木製", "木づかい", "木育", "市産材", "町産材", "村産材", "合板"],
    weak: ["木構造", "内装木質化", "木質化", "ウッド", "木工", "家具", "建築物", "住宅"],
    industry: ["製造業", "建設業"],
  },
  gx: {
    label: "GX・脱炭素・エネルギー",
    weight: 1.0,
    query: ["GX", "脱炭素", "カーボンニュートラル", "省エネ", "再エネ", "バイオマス"],
    strong: ["GX", "脱炭素", "カーボンニュートラル", "省エネ", "省エネルギー", "再エネ", "再生可能エネルギー", "バイオマス", "温室効果ガス", "CO2", "ＣＯ２", "二酸化炭素", "J-クレジット", "Ｊ－クレジット", "カーボンクレジット", "ゼロカーボン", "太陽光", "蓄電池", "水素", "ZEB", "ZEH", "グリーントランスフォーメーション"],
    weak: ["排出削減", "エネルギー", "高効率", "断熱", "EV", "電気自動車", "木質バイオマス", "薪", "ペレット", "熱利用"],
    usePurpose: ["エコ・SDGs活動支援がほしい"],
  },
  sustainability: {
    label: "サステナビリティ・循環経済",
    weight: 0.7,
    query: ["SDGs", "循環経済", "サステナビリティ", "環境保全"],
    strong: ["SDGs", "循環経済", "サーキュラーエコノミー", "サステナビリティ", "サステナブル", "持続可能", "環境保全", "生物多様性", "資源循環", "リサイクル", "自然共生", "ネイチャーポジティブ", "グリーン"],
    weak: ["環境", "廃棄物", "プラスチック", "3R", "エコ", "地球温暖化", "気候変動", "防災", "減災", "国土強靱化"],
    usePurpose: ["エコ・SDGs活動支援がほしい"],
  },
  dx: {
    label: "一次産業DX・AI・実証",
    weight: 0.8,
    query: ["スマート農業", "一次産業", "実証", "AI"],
    strong: ["スマート林業", "スマート農業", "スマート水産", "一次産業", "AI", "ＡＩ", "人工知能", "IoT", "ドローン", "DX", "ＤＸ", "デジタル", "社会実装", "ICT", "ロボット", "リモートセンシング", "衛星"],
    weak: ["実証", "データ", "システム", "自動化", "省力化", "研究開発", "スタートアップ", "イノベーション", "農林水産", "6次産業"],
    usePurpose: ["研究開発・実証事業を行いたい", "設備整備・IT導入をしたい"],
  },
};

/**
 * カテゴリ指定から API に投げるキーワードを決める。
 * all のときは各カテゴリ先頭 maxPerCategory 語に絞る（サブリクエスト節約）。
 */
export function queryKeywords(category: Category | "all", userKeyword?: string, maxPerCategory = 2): string[] {
  const words: string[] = [];
  if (userKeyword) words.push(...splitUserKeyword(userKeyword));
  const cats = category === "all" ? CATEGORIES : [category];
  for (const c of cats) {
    const q = PRESETS[c].query;
    words.push(...(category === "all" ? q.slice(0, maxPerCategory) : q));
  }
  return dedupe(words);
}

/** スペース区切りの複数語を個別キーワードに分割（2文字未満は除外） */
export function splitUserKeyword(k: string): string[] {
  return k
    .split(/[\s\u3000,、]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && w.length <= 255);
}

export function dedupe<T>(arr: T[]): T[] {
  return [...new Set(arr)];
}

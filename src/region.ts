/** 地域フィルタ（Jグランツ target_area_search は「全国」「関東地方」「東京都」等を " / " 区切りで持つ） */

const REGIONS: Record<string, string[]> = {
  北海道地方: ["北海道"],
  東北地方: ["青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県"],
  関東地方: ["茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県"],
  中部地方: ["新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県", "静岡県", "愛知県"],
  近畿地方: ["三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県"],
  中国地方: ["鳥取県", "島根県", "岡山県", "広島県", "山口県"],
  四国地方: ["徳島県", "香川県", "愛媛県", "高知県"],
  九州・沖縄地方: ["福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県"],
};

const ALL_PREFS = Object.values(REGIONS).flat();

/** "岐阜" → "岐阜県", "東京" → "東京都" のように正規化（不明ならそのまま） */
export function normalizePrefecture(input: string): string {
  const s = input.trim();
  if (ALL_PREFS.includes(s)) return s;
  const hit = ALL_PREFS.find((p) => p.replace(/[都道府県]$/, "") === s);
  return hit ?? s;
}

export function regionOfPrefecture(pref: string): string | null {
  for (const [region, prefs] of Object.entries(REGIONS)) if (prefs.includes(pref)) return region;
  return null;
}

/**
 * 対象地域 target が、指定地域 region の事業者に適用されうるか。
 * 全国・海外以外で未設定(null)の場合は「判定不能」として true（取りこぼし防止）。
 */
export function areaMatches(target: string | null | undefined, region: string): boolean {
  if (!target) return true;
  const areas = target.split(/\s*\/\s*/);
  if (areas.includes("全国")) return true;
  const pref = normalizePrefecture(region);
  const parentRegion = regionOfPrefecture(pref);
  return areas.some((a) => a === pref || a === region || (parentRegion !== null && a === parentRegion) || a.includes(region));
}

export function isNationwide(target: string | null | undefined): boolean {
  return !!target && target.split(/\s*\/\s*/).includes("全国");
}

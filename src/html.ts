/** Jグランツ detail(HTML) をプレーンテキスト化し、見出しで節に分ける */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  yen: "¥",
  times: "×",
  hellip: "…",
  middot: "・",
  ensp: " ",
  emsp: " ",
  rarr: "→",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

export function htmlToText(html: string | null | undefined): string {
  if (!html) return "";
  let s = html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n・")
    .replace(/<\/(p|div|li|h[1-6]|tr|ul|ol|table|blockquote)>/gi, "\n")
    .replace(/<(td|th)[^>]*>/gi, " ")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, text: string) => {
      const t = text.replace(/<[^>]+>/g, "").trim();
      return t && t !== href ? `${t}（${href}）` : href;
    })
    .replace(/<[^>]+>/g, "");
  s = decodeEntities(s);
  return s
    .split("\n")
    .map((l) => l.replace(/[ \t\u00a0\u3000]+/g, " ").trim())
    .filter((l, i, arr) => l !== "" || (i > 0 && arr[i - 1] !== ""))
    .join("\n")
    .trim();
}

export interface Section {
  heading: string;
  body: string;
}

const HEADING_RE = /^(?:[■□◆◇●◎▼▶]\s*|【[^】]{1,30}】|［[^］]{1,30}］|\[[^\]]{1,30}\]|第?[0-9０-９]{1,2}[.．、]\s*|[（(][0-9０-９]{1,2}[）)]\s*)/;

/** 「■対象者」「【対象経費】」などの見出し行で本文を節に分割 */
export function splitSections(text: string): Section[] {
  const lines = text.split("\n");
  const sections: Section[] = [];
  let cur: Section = { heading: "", body: "" };
  for (const line of lines) {
    const isHeading = HEADING_RE.test(line) && line.length <= 40;
    if (isHeading) {
      if (cur.heading || cur.body.trim()) sections.push(cur);
      const m = line.match(/^【([^】]+)】(.*)$/);
      const heading = m ? m[1] : line.replace(HEADING_RE, "");
      cur = { heading: heading.trim(), body: m && m[2].trim() ? m[2].trim() + "\n" : "" };
    } else {
      cur.body += line + "\n";
    }
  }
  if (cur.heading || cur.body.trim()) sections.push(cur);
  return sections.map((s) => ({ heading: s.heading, body: s.body.trim() }));
}

export type SectionKey = "overview" | "eligibility" | "eligible_expenses" | "subsidy_rate" | "application_method" | "requirements" | "period";

const SECTION_PATTERNS: Record<SectionKey, RegExp> = {
  overview: /目的|概要|趣旨|事業内容/,
  eligibility: /対象者|対象事業者|対象事業主|補助対象者|助成対象者|交付対象者|申請者|申請資格|応募資格|対象となる(方|者|事業者)|対象企業/,
  eligible_expenses: /対象経費|補助対象経費|助成対象経費|対象となる経費|経費/,
  subsidy_rate: /補助率|助成率|補助額|助成額|補助金額|補助上限|上限額/,
  application_method: /申請方法|応募方法|申請手続|申請の流れ|提出方法|提出先|申請先|問い?合わ?せ/,
  requirements: /要件|条件|留意|注意/,
  period: /期間|期限|締切|スケジュール/,
};

/** 見出しから既知の項目を抽出。見つからない項目は含まれない */
export function extractKnownSections(text: string, maxLen = 1200): Partial<Record<SectionKey, string>> {
  const out: Partial<Record<SectionKey, string>> = {};
  const sections = splitSections(text).filter((s) => s.heading);
  for (const key of Object.keys(SECTION_PATTERNS) as SectionKey[]) {
    const hits = sections.filter((s) => SECTION_PATTERNS[key].test(s.heading) && s.body);
    if (hits.length) {
      out[key] = truncate(hits.map((h) => `【${h.heading}】\n${h.body}`).join("\n\n"), maxLen);
    }
  }
  return out;
}

export function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max) + "…（省略）";
}

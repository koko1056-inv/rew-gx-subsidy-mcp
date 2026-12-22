const DAY = 86_400_000;

/** 日本時間の暦日で from → to の日数（to が過去なら負） */
export function daysBetween(from: Date, to: Date): number {
  const jst = (d: Date) => Math.floor((d.getTime() + 9 * 3600_000) / DAY);
  return jst(to) - jst(from);
}

export function formatJst(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const j = new Date(d.getTime() + 9 * 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${j.getUTCFullYear()}-${p(j.getUTCMonth() + 1)}-${p(j.getUTCDate())} ${p(j.getUTCHours())}:${p(j.getUTCMinutes())} JST`;
}

export function formatYen(n: number | null | undefined): string {
  if (!n) return "不明（要確認）";
  if (n >= 100_000_000 && n % 1_000_000 === 0) return `${(n / 100_000_000).toLocaleString("ja-JP")}億円`;
  if (n >= 10_000 && n % 10_000 === 0) return `${(n / 10_000).toLocaleString("ja-JP")}万円`;
  return `${n.toLocaleString("ja-JP")}円`;
}

/** 同時実行数を制限して map（Workers の同時接続上限 6 に配慮） */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

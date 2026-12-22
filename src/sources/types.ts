import type { SearchParams, SubsidyDetail, SubsidySummary } from "../types";

/**
 * 補助金データソースの抽象。
 *
 * MVP では Jグランツ（./jgrants.ts）のみ実装。将来、林野庁・環境省・経産省などの
 * GX / 木材系の公募ページや公募リストを追加する場合は、このインターフェースを実装した
 * クラスを作り、src/sources/index.ts の createSources() に足すだけで検索対象に入る。
 *
 * - id はソース間で衝突しないよう、Jグランツ以外は "<source>:<id>" の形にすること。
 * - getDetail は自ソースの id でなければ null を返すこと。
 */
export interface SubsidySource {
  readonly name: string;
  /** 1キーワードで検索（キーワードはスペースなし 2〜255 文字が前提） */
  search(params: SearchParams): Promise<SubsidySummary[]>;
  /** 詳細取得。見つからない・対象外の id なら null */
  getDetail(id: string): Promise<SubsidyDetail | null>;
  /** この id を扱えるか */
  owns(id: string): boolean;
}

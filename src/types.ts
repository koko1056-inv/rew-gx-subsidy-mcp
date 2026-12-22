/** Worker のバインディング / 環境変数 */
export interface Env {
  /** 設定されていれば Bearer 認証を有効化（secret 推奨） */
  MCP_AUTH_TOKEN?: string;
  /** ReW プロフィールの上書き JSON（部分指定可） */
  REW_PROFILE_JSON?: string;
  /** 検索結果キャッシュ秒数（既定 10800 = 3h） */
  CACHE_TTL_SECONDS?: string;
  /** 詳細キャッシュ秒数（既定 21600 = 6h） */
  DETAIL_CACHE_TTL_SECONDS?: string;
  /** 任意の KV キャッシュ */
  SUBSIDY_CACHE?: KVNamespace;
}

/** 一覧 API 1件（データソース非依存の正規化形） */
export interface SubsidySummary {
  id: string;
  /** 管理番号（Jグランツの S-xxxxxxx など） */
  name: string | null;
  title: string;
  institution_name: string | null;
  target_area: string | null;
  subsidy_max_limit: number | null;
  acceptance_start: string | null;
  acceptance_end: string | null;
  target_number_of_employees: string | null;
  /** データソース名（jgrants など） */
  source: string;
}

export interface SubsidyRound {
  target_area: string | null;
  target_area_detail: string | null;
  fiscal_year_round: string | null;
  acceptance_start: string | null;
  acceptance_end: string | null;
  project_end_deadline: string | null;
}

/** 詳細 API 1件（正規化形） */
export interface SubsidyDetail extends SubsidySummary {
  catch_phrase: string | null;
  /** HTML → プレーンテキスト化した本文 */
  detail_text: string;
  use_purpose: string[];
  industry: string[];
  subsidy_rate: string | null;
  request_reception: string | null;
  is_enable_multiple_request: boolean | null;
  official_url: string | null;
  granttype: string | null;
  /** 添付ファイルはファイル名のみ（base64本体は返さない） */
  attachments: {
    application_guidelines: string[];
    outline_of_grant: string[];
    application_form: string[];
  };
  rounds: SubsidyRound[];
}

export interface SearchParams {
  keyword: string;
  /** true = 募集期間内のみ */
  openOnly: boolean;
  usePurpose?: string;
  industry?: string;
  targetArea?: string;
}

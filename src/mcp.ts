import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { loadRewProfile } from "./rew-profile";
import type { SubsidySource } from "./sources/types";
import { MAX_EVALUATE_BATCH, evaluateRewFit, getSubsidyDetail, searchSubsidies } from "./tools";

export const SERVER_NAME = "rew-gx-subsidy-mcp";
export const SERVER_VERSION = "0.1.0";

const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const fail = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

export interface ServerDeps {
  sources: SubsidySource[];
  profileJson?: string;
  now?: () => Date;
}

export function createMcpServer(deps: ServerDeps): McpServer {
  const now = deps.now ?? (() => new Date());
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        "ReW（木材・林業・GX・脱炭素・AI/一次産業の社会実装）向けの補助金・助成金検索＆適合判定サーバーです。" +
        "データ源はデジタル庁 Jグランツ公開API。通常は search_subsidies → get_subsidy_detail → evaluate_rew_fit の順で使います。" +
        "evaluate_rew_fit の結果はルールベースの一次判定なので、最終判断は本文と公募要領を読んで行ってください。",
    },
  );

  server.registerTool(
    "search_subsidies",
    {
      title: "林業・木材・GX系 補助金検索",
      description:
        "Jグランツから林業・木材・GX・脱炭素・サステナビリティ・一次産業DX向けの補助金/助成金を検索します。" +
        "カテゴリごとのプリセットキーワードで複数検索し、重複排除・関連度スコアで並べ替え、ノイズを足切りします。" +
        "上位数件は詳細を取得して補助率・要約を補います（その他は get_subsidy_detail で取得）。",
      inputSchema: {
        keyword: z.string().max(255).optional().describe("追加の検索語（任意）。スペース区切りで複数可。各語2文字以上"),
        category: z.enum(["forestry", "timber", "gx", "sustainability", "dx", "all"]).default("all").describe("forestry=林業・森林, timber=木材・木造, gx=GX・脱炭素, sustainability=サステナ・循環, dx=一次産業DX・AI, all=全部"),
        region: z.string().max(20).optional().describe("都道府県名など（例: 岐阜県, 北海道）。全国対象の公募は常に含みます"),
        status: z.enum(["open", "all"]).default("open").describe("open=募集期間内のみ, all=公募予定を含む未締切のもの全部"),
        limit: z.number().int().min(1).max(50).default(20).describe("最大件数"),
        enrich_top: z.number().int().min(0).max(10).default(8).describe("詳細を取得して補う上位件数（0で一覧情報のみ・高速）"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        return json(await searchSubsidies(deps.sources, args, now()));
      } catch (e) {
        return fail(`検索に失敗しました: ${(e as Error).message}`);
      }
    },
  );

  server.registerTool(
    "get_subsidy_detail",
    {
      title: "補助金の詳細",
      description:
        "補助金IDから公募の概要・対象者・対象経費・補助率・上限額・公募期間・申請方法・公式URLを返します。" +
        "本文 HTML はプレーンテキスト化し、添付ファイル（公募要領など）はファイル名のみ返します。",
      inputSchema: {
        subsidy_id: z.string().min(1).max(64).describe("search_subsidies の id（Jグランツの18文字以内のID）"),
        max_text_length: z.number().int().min(500).max(20000).default(5000).describe("本文抜粋の最大文字数"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ subsidy_id, max_text_length }) => {
      try {
        const d = await getSubsidyDetail(deps.sources, subsidy_id, now(), max_text_length);
        return d ? json(d) : fail(`補助金 ID「${subsidy_id}」が見つかりませんでした。search_subsidies の id を指定してください。`);
      } catch (e) {
        return fail(`詳細取得に失敗しました: ${(e as Error).message}`);
      }
    },
  );

  server.registerTool(
    "evaluate_rew_fit",
    {
      title: "ReW 適合度チェック",
      description:
        "補助金が ReW にどれだけ合うかをルールベースで判定します。領域一致・締切余裕度・金額規模・想定ハードル・未確定要件・次のアクション・適合スコア/ランク（根拠つき）を返します。" +
        `subsidy_id か subsidy_ids（最大${MAX_EVALUATE_BATCH}件）、または search_subsidies の results をそのまま subsidies に渡せます。最終判断は呼び出し元で行ってください。`,
      inputSchema: {
        subsidy_id: z.string().max(64).optional().describe("評価する補助金ID"),
        subsidy_ids: z.array(z.string().max(64)).max(20).optional().describe("複数評価する場合のID配列"),
        subsidies: z.array(z.object({ id: z.string().max(64) }).passthrough()).max(20).optional().describe("search_subsidies の results 配列（id だけ使います）"),
        project_note: z.string().max(4000).optional().describe("今回検討中の取り組みメモ（任意）。例: 県産材CLTを使った防災備蓄倉庫の実証"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ subsidy_id, subsidy_ids, subsidies, project_note }) => {
      const ids = [...(subsidy_ids ?? []), ...(subsidies ?? []).map((s) => s.id)];
      if (!subsidy_id && ids.length === 0) return fail("subsidy_id / subsidy_ids / subsidies のいずれかを指定してください。");
      try {
        const { profile, warning } = loadRewProfile(deps.profileJson);
        const out = await evaluateRewFit(deps.sources, profile, { subsidy_id, subsidy_ids: ids, project_note }, now());
        return json(warning ? { profile_warning: warning, ...out } : out);
      } catch (e) {
        return fail(`適合判定に失敗しました: ${(e as Error).message}`);
      }
    },
  );

  return server;
}

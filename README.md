# rew-gx-subsidy-mcp

ReW 専用「林業・木材・GX・サステナビリティ特化 補助金・助成金検索＆適合判定」Remote MCP サーバー（Cloudflare Workers + TypeScript）。

- データ源：デジタル庁 [Jグランツ公開API](https://developers.digital.go.jp/documents/jgrants/api/)（認証不要）
- エンドポイント：`POST /mcp`（Streamable HTTP・ステートレス）、`GET /health`
- 認証：シークレット `MCP_AUTH_TOKEN` を設定したときだけ `Authorization: Bearer <token>` が必須（未設定なら認証なし）
- キャッシュ：Workers KV（任意）または Cache API。検索結果は 3 時間、詳細は 6 時間（`wrangler.toml` の vars で変更可）

## MCP ツール

| ツール | 内容 |
|---|---|
| `search_subsidies` | `keyword`（任意）/ `category`（forestry・timber・gx・sustainability・dx・all）/ `region` / `status`（open=募集中のみ, all=公募予定を含む未締切）/ `limit`。カテゴリごとのプリセット語で複数検索し、id で重複排除。関連度スコアで並べ替え、ノイズを足切り。上位数件（`enrich_top`、既定 8）は詳細を取得して補助率・要約を補う |
| `get_subsidy_detail` | `subsidy_id` から概要・対象者・対象経費・補助率・上限額・公募期間（公募回ごと）・申請方法・公式URL を返す。本文はプレーンテキスト化。添付ファイルは名前だけ返す |
| `evaluate_rew_fit` | `subsidy_id` / `subsidy_ids` / `subsidies`（検索結果の配列）と任意の `project_note` を受け取り、ReW プロフィールとのルールベース適合判定を返す。返す項目は領域一致、締切余裕度、金額規模、ハードル、未確定要件、次のアクション、スコアとランク（根拠つき）。最終判断は呼び出し元の Claude が行う前提 |

おすすめの使い方（Claude へのお願い例）：「GX と木材の補助金で募集中のものを探して、上位5件を ReW 適合判定して」

## ① デプロイ手順

```bash
# 1. 依存インストール
npm install

# 2. 動作確認
npm run typecheck      # tsc --noEmit
npm test               # vitest
npm run build          # wrangler deploy --dry-run
npm run dev            # http://localhost:8787/health, /mcp

# 3. Cloudflare にログイン
npx wrangler login

# 4.（任意）KV キャッシュを作る。作らない場合は Cache API が使われる
npx wrangler kv namespace create SUBSIDY_CACHE
#   → 出力された id を wrangler.toml の [[kv_namespaces]] に書き、コメントを外す

# 5.（任意・推奨）Bearer トークンを設定する
npx wrangler secret put MCP_AUTH_TOKEN
#   → 任意の長いランダム文字列を入力（例: openssl rand -hex 32 で作る）

# 6.（任意）ReW プロフィールを上書きする（後述）
npx wrangler secret put REW_PROFILE_JSON

# 7. デプロイ
npx wrangler deploy
#   → https://rew-gx-subsidy-mcp.<your-subdomain>.workers.dev
curl https://rew-gx-subsidy-mcp.<your-subdomain>.workers.dev/health
```

ローカルの `wrangler dev` でトークンを試すときは、`.dev.vars.example` を `.dev.vars` にコピーして値を入れてください（`.dev.vars` は git 管理外）。

## ② ReW プロフィールのカスタマイズ（`src/rew-profile.ts`）

- デフォルトに入れているのは確実に分かっている事業領域だけです：木材、林業、GX・脱炭素、AI/DX・一次産業の社会実装、防災・公共での木材活用、日本国内。
- 所在地・従業員数・資本金・設立年・法人格・中小企業該当性・gBizID・業種は `null`（未設定）にしてあります。未設定の項目は `evaluate_rew_fit` が「確認すべき未確定要件」として返し、推測では判定しません。

変更方法は次の 2 通りです。

1. **ファイルを編集する**：`src/rew-profile.ts` の `DEFAULT_REW_PROFILE` を書き換えて再デプロイします。キーワードや重み（`domains`）の調整もここで行います。
2. **環境変数 / シークレット `REW_PROFILE_JSON` を使う**：部分的な JSON を渡すとデフォルトにマージされます。`company` はキー単位でマージ、配列は丸ごと置き換えです。

```json
{
  "company": {
    "location_prefecture": "東京都",
    "employees": 12,
    "capital_jpy": 10000000,
    "is_sme": true,
    "has_gbizid_prime": true,
    "industries": ["学術研究、専門・技術サービス業", "建設業"]
  },
  "min_prep_days": 30
}
```

`industries` には Jグランツの業種名（例：`農業、林業`、`建設業`、`製造業`、`情報通信業`）をそのまま入れます。不正な JSON を渡すとデフォルトで動き、ツールの結果に `profile_warning` が付きます。

## ③ AI クライアントからの接続

URL は `https://rew-gx-subsidy-mcp.<your-subdomain>.workers.dev/mcp` です。

### Claude.ai（Web / デスクトップ / モバイル）
設定 → コネクタ → 「カスタムコネクタを追加」で上記の URL を入力します。
※ Claude.ai のカスタムコネクタには固定の Bearer ヘッダーを入れる欄がありません。Claude.ai から使う場合は `MCP_AUTH_TOKEN` を設定しない（URL を公開しない運用）か、下の mcp-remote 経由で Claude Desktop から使ってください。

### Claude Code
```bash
# 認証なし
claude mcp add --transport http rew-subsidy https://rew-gx-subsidy-mcp.<sub>.workers.dev/mcp
# Bearer 認証あり
claude mcp add --transport http rew-subsidy https://rew-gx-subsidy-mcp.<sub>.workers.dev/mcp \
  --header "Authorization: Bearer <MCP_AUTH_TOKEN>"
```

### Claude Desktop（`claude_desktop_config.json`、mcp-remote 経由）
```json
{
  "mcpServers": {
    "rew-subsidy": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote",
        "https://rew-gx-subsidy-mcp.<sub>.workers.dev/mcp",
        "--header", "Authorization:${AUTH_HEADER}"
      ],
      "env": { "AUTH_HEADER": "Bearer <MCP_AUTH_TOKEN>" }
    }
  }
}
```
認証なしで使う場合は `--header` と `env` を削除します。

### その他（Grok など Remote MCP 対応クライアント）
Streamable HTTP の MCP サーバーとして `/mcp` の URL を登録し、必要なら `Authorization: Bearer <token>` ヘッダーを付けます。旧 HTTP+SSE 方式（`/sse`）には対応していません（`/sse` は 410 を返して `/mcp` を案内します）。SSE しか使えないクライアントは `npx mcp-remote <url>/mcp` でブリッジしてください。

## 構成

```
src/
  index.ts          Worker エントリ（/health, /mcp, 認証, CORS）
  mcp.ts            MCP サーバーとツール定義（zod スキーマ）
  tools.ts          3 ツールのロジック（検索マージ・足切り・詳細整形・一括評価）
  fit.ts            ReW 適合判定（スコア、ハードル、次アクション）
  relevance.ts      関連度スコア（ノイズ除去）
  keywords.ts       カテゴリ別プリセットキーワード
  region.ts         都道府県・地方の地域判定
  html.ts           HTML→テキスト、■見出しの節抽出
  rew-profile.ts    ReW プロフィール（ここを編集）
  cache.ts          KV / Cache API キャッシュ
  sources/
    types.ts        SubsidySource インターフェース（search / getDetail）
    jgrants.ts      Jグランツ実装
    index.ts        データソース登録（将来 林野庁・環境省・経産省を追加する場所）
test/               vitest（実 API から取った fixture を使うモックテスト）
```

## 制限・注意

- Jグランツの keyword 検索は本文も対象のため、無関係な案件も返ってきます。タイトル・本文・利用目的・業種でスコアを付け、閾値（3）未満は除外しています。除外件数は `filtered_out_as_noise` で確認できます。
- 1 回の検索で外部 API に送るリクエストは、検索語 14 件以下と詳細 10 件以下です（Workers 無料プランのサブリクエスト上限 50 に収まる設計）。
- 適合判定はルールベースの一次スクリーニングです。申請できるかどうかは、必ず最新の公募要領と実施機関への確認で判断してください。

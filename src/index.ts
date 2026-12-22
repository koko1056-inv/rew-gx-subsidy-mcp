import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SERVER_NAME, SERVER_VERSION, createMcpServer } from "./mcp";
import { createSources } from "./sources";
import type { SubsidySource } from "./sources/types";
import type { Env } from "./types";

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
};

function withCors(res: Response): Response {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(CORS_HEADERS)) r.headers.set(k, v);
  return r;
}

const jsonResponse = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  withCors(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...extra } }));

/** 長さに依存しにくい比較（タイミング攻撃の緩和） */
function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** MCP_AUTH_TOKEN が設定されている場合のみ Bearer 認証。OK なら null */
export function checkAuth(req: Request, env: Env): Response | null {
  const token = env.MCP_AUTH_TOKEN?.trim();
  if (!token) return null;
  const h = req.headers.get("authorization") ?? "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (m && safeEqual(m[1].trim(), token)) return null;
  return jsonResponse({ error: "unauthorized", message: "Authorization: Bearer <token> が必要です" }, 401, {
    "www-authenticate": 'Bearer realm="rew-gx-subsidy-mcp"',
  });
}

/** ステートレス Streamable HTTP（リクエストごとにサーバーを生成。Durable Object 不要） */
export async function handleMcp(req: Request, env: Env, sources: SubsidySource[]): Promise<Response> {
  if (req.method === "GET" || req.method === "DELETE") {
    // ステートレス運用のためサーバー発の SSE ストリーム / セッション削除は非対応
    return jsonResponse({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed (stateless server: use POST)" }, id: null }, 405, { allow: "POST, OPTIONS" });
  }
  const server = createMcpServer({ sources, profileJson: env.REW_PROFILE_JSON });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return withCors(await transport.handleRequest(req));
  } finally {
    // JSON レスポンスモードではレスポンス確定後に閉じてよい
    void transport.close().catch(() => {});
    void server.close().catch(() => {});
  }
}

export interface AppOptions {
  /** テスト用にデータソースを差し替える */
  sourcesFactory?: (env: Env) => SubsidySource[];
}

export function createApp(opts: AppOptions = {}) {
  const sourcesFactory = opts.sourcesFactory ?? createSources;
  return {
    async fetch(req: Request, env: Env): Promise<Response> {
      const url = new URL(req.url);
      const path = url.pathname.replace(/\/+$/, "") || "/";

      if (req.method === "OPTIONS") return withCors(new Response(null, { status: 204 }));

      if (path === "/health") {
        return jsonResponse({
          ok: true,
          name: SERVER_NAME,
          version: SERVER_VERSION,
          auth: env.MCP_AUTH_TOKEN ? "bearer" : "none",
          cache: env.SUBSIDY_CACHE ? "kv" : "cache-api",
          endpoints: { mcp: "/mcp" },
          time: new Date().toISOString(),
        });
      }

      if (path === "/") {
        return jsonResponse({ name: SERVER_NAME, version: SERVER_VERSION, mcp_endpoint: `${url.origin}/mcp`, health: `${url.origin}/health` });
      }

      if (path === "/mcp" || path === "/sse") {
        const unauthorized = checkAuth(req, env);
        if (unauthorized) return unauthorized;
        if (path === "/sse") {
          // 旧 HTTP+SSE トランスポートはセッション保持が必要なため非対応。Streamable HTTP を案内する。
          return jsonResponse(
            { error: "sse_not_supported", message: "このサーバーは Streamable HTTP のみ対応です。/mcp に接続してください（古いクライアントは npx mcp-remote <url>/mcp を使用）。", mcp_endpoint: `${url.origin}/mcp` },
            410,
          );
        }
        try {
          return await handleMcp(req, env, sourcesFactory(env));
        } catch (e) {
          return jsonResponse({ jsonrpc: "2.0", error: { code: -32603, message: `Internal error: ${(e as Error).message}` }, id: null }, 500);
        }
      }

      return jsonResponse({ error: "not_found" }, 404);
    },
  };
}

export default createApp() satisfies ExportedHandler<Env>;

import { describe, expect, it } from "vitest";
import { createApp } from "../src/index";
import type { Env } from "../src/types";
import { mockSource } from "./helpers";

const app = createApp({ sourcesFactory: () => [mockSource()] });
const BASE = "https://example.workers.dev";

const rpc = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${BASE}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });

const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } };

describe("worker", () => {
  it("GET /health", async () => {
    const res = await app.fetch(new Request(`${BASE}/health`), {} as Env);
    expect(res.status).toBe(200);
    const j = (await res.json()) as { ok: boolean; auth: string };
    expect(j.ok).toBe(true);
    expect(j.auth).toBe("none");
  });

  it("MCP initialize / tools/list", async () => {
    const r1 = await app.fetch(rpc(init), {} as Env);
    expect(r1.status).toBe(200);
    const j1 = (await r1.json()) as { result: { serverInfo: { name: string } } };
    expect(j1.result.serverInfo.name).toBe("rew-gx-subsidy-mcp");

    const r2 = await app.fetch(rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }), {} as Env);
    const j2 = (await r2.json()) as { result: { tools: { name: string }[] } };
    expect(j2.result.tools.map((t) => t.name).sort()).toEqual(["evaluate_rew_fit", "get_subsidy_detail", "search_subsidies"]);
  });

  it("tools/call search_subsidies / evaluate_rew_fit", async () => {
    const r = await app.fetch(rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_subsidies", arguments: { category: "forestry", status: "all", enrich_top: 2 } } }), {} as Env);
    const j = (await r.json()) as { result: { content: { text: string }[]; isError?: boolean } };
    expect(j.result.isError).toBeFalsy();
    const out = JSON.parse(j.result.content[0].text);
    expect(out.count).toBeGreaterThan(0);

    const r2 = await app.fetch(rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "evaluate_rew_fit", arguments: { subsidies: out.results.slice(0, 2) } } }), {} as Env);
    const j2 = (await r2.json()) as { result: { content: { text: string }[] } };
    expect(JSON.parse(j2.result.content[0].text).evaluated).toBeGreaterThan(0);

    const r3 = await app.fetch(rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "evaluate_rew_fit", arguments: {} } }), {} as Env);
    const j3 = (await r3.json()) as { result: { isError: boolean } };
    expect(j3.result.isError).toBe(true);
  });

  it("MCP_AUTH_TOKEN 設定時は Bearer 必須（/health は認証不要）", async () => {
    const env = { MCP_AUTH_TOKEN: "s3cret" } as Env;
    expect((await app.fetch(rpc(init), env)).status).toBe(401);
    expect((await app.fetch(rpc(init, { authorization: "Bearer wrong" }), env)).status).toBe(401);
    expect((await app.fetch(rpc(init, { authorization: "Bearer s3cret" }), env)).status).toBe(200);
    expect((await app.fetch(new Request(`${BASE}/health`), env)).status).toBe(200);
  });

  it("GET /mcp は 405、未知パスは 404、/sse は Streamable HTTP を案内", async () => {
    expect((await app.fetch(new Request(`${BASE}/mcp`), {} as Env)).status).toBe(405);
    expect((await app.fetch(new Request(`${BASE}/nope`), {} as Env)).status).toBe(404);
    const sse = await app.fetch(new Request(`${BASE}/sse`), {} as Env);
    expect(sse.status).toBe(410);
    expect(((await sse.json()) as { mcp_endpoint: string }).mcp_endpoint).toContain("/mcp");
  });
});

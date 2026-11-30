// MCP over HTTP end to end: real Keycloak tokens, real Postgres, real MCP client.
// Requires both containers: npm run db:up

import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifier } from "../src/auth.js";
import { createHttpServer } from "../src/http.js";
import { loadCatalog } from "../src/sql/catalog.js";

const ISSUER = process.env.OIDC_ISSUER!;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const owner = new pg.Pool({ connectionString: process.env.OWNER_DATABASE_URL });
let server: ReturnType<typeof createHttpServer>;
let base: string;

beforeAll(async () => {
  server = createHttpServer(
    pool,
    await loadCatalog(pool),
    createVerifier({ issuer: ISSUER, audience: "scoped-sql-mcp", usernameClaim: "preferred_username" }),
    { publicUrl: "http://localhost:0", issuer: ISSUER },
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await pool.end();
  await owner.end();
});

/** Password grant: test-only shortcut. Real users log in through the browser. */
async function tokens(username: string): Promise<{ access_token: string; id_token: string }> {
  const res = await fetch(`${ISSUER}/protocol/openid-connect/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "password",
      client_id: "scoped-cli",
      username,
      password: "dev-only-password",
      scope: "openid",
    }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { access_token: string; id_token: string };
}

async function ask(token: string, sql: string): Promise<{ text: string; isError: boolean }> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  try {
    const r = await client.callTool({ name: "run_query", arguments: { sql } });
    return { text: (r.content as { text: string }[])[0]!.text, isError: r.isError === true };
  } finally {
    await client.close();
  }
}

const count = async (token: string, sql: string) => Number(JSON.parse((await ask(token, sql)).text).rows[0][0]);

describe("MCP over HTTP with Keycloak tokens", () => {
  it("the token decides what the same question returns", async () => {
    const sql = "select count(*) from cases";
    const [sofie, karen, birgitte] = await Promise.all(
      ["sofie.lind", "karen.vinther", "birgitte.krag"].map(async (u) => count((await tokens(u)).access_token, sql)),
    );
    const teamCases = await owner.query<{ n: string }>(
      `select count(*) as n from cases k join customers c on c.id = k.customer_id
       join teams t on t.id = c.team_id where t.name = 'Kundeservice Øst'`,
    );
    expect(karen).toBe(Number(teamCases.rows[0]!.n));
    expect(sofie).toBeGreaterThan(0);
    expect(sofie).toBeLessThan(karen!);
    expect(birgitte).toBe(0);
  });

  it("a valid login without an employee record sees nothing", async () => {
    const t = (await tokens("outsider.test")).access_token;
    expect(await count(t, "select count(*) from customers")).toBe(0);
  });

  it("refuses requests without a token, and points to the authorization server", async () => {
    const res = await fetch(`${base}/mcp`, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/resource_metadata=".*oauth-protected-resource"/);
    const meta = await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json();
    expect(meta.authorization_servers).toEqual([ISSUER]);
  });

  it("refuses an ID token (wrong audience) where an access token is required", async () => {
    const { id_token } = await tokens("karen.vinther");
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${id_token}` },
      body: "{}",
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/error="invalid_token"/);
  });

  it("refuses a token with a changed username", async () => {
    const [h, p, s] = (await tokens("sofie.lind")).access_token.split(".");
    const claims = JSON.parse(Buffer.from(p!, "base64url").toString());
    claims.preferred_username = "karen.vinther";
    const forged = `${h}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${s}`;
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${forged}` }, body: "{}" });
    expect(res.status).toBe(401);
  });

  it("does not echo the reason details or token in error bodies beyond the error code", async () => {
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: { Authorization: "Bearer abc.def.ghi" }, body: "{}" });
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain("abc.def.ghi");
  });

  it("a session belongs to the user who opened it", async () => {
    const sofie = (await tokens("sofie.lind")).access_token;
    const karen = (await tokens("karen.vinther")).access_token;
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${sofie}` } },
    });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(transport);
    try {
      const call = { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "run_query", arguments: { sql: "select 1" } } };
      const headers = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "mcp-session-id": transport.sessionId!,
        "mcp-protocol-version": "2025-06-18",
      };
      // Karen's valid token with Sofie's session id: refused, same as an unknown session.
      const hijack = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { ...headers, Authorization: `Bearer ${karen}` },
        body: JSON.stringify(call),
      });
      expect(hijack.status).toBe(404);
      const unknown = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { ...headers, Authorization: `Bearer ${sofie}`, "mcp-session-id": "00000000-0000-0000-0000-000000000000" },
        body: JSON.stringify(call),
      });
      expect(unknown.status).toBe(404);
    } finally {
      await transport.terminateSession();
      await client.close();
    }
  });

  it("asks for approval over HTTP before reading personal data", async () => {
    const t = (await tokens("sofie.lind")).access_token;
    const asked: string[] = [];
    const client = new Client({ name: "test", version: "0" }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      asked.push(req.params.message);
      return { action: "accept" };
    });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${t}` } },
      }),
    );
    try {
      const r = await client.callTool({ name: "run_query", arguments: { sql: "select email from customers limit 1" } });
      expect(r.isError).toBeFalsy();
      expect(asked).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it("a request without a session must start one", async () => {
    const t = (await tokens("sofie.lind")).access_token;
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "run_query", arguments: { sql: "select 1" } } }),
    });
    expect(res.status).toBe(400);
  });

  it("only allows POST and DELETE", async () => {
    const t = (await tokens("sofie.lind")).access_token;
    const res = await fetch(`${base}/mcp`, { method: "GET", headers: { Authorization: `Bearer ${t}` } });
    expect(res.status).toBe(405);
  });

  // Found by the security reviewer: one request with a batch of 60 slow queries blocked the
  // DB pool for everyone for 30 s, and aborting the request did not stop the queries.
  it("rejects JSON-RPC batches", async () => {
    const t = (await tokens("sofie.lind")).access_token;
    const call = { jsonrpc: "2.0", method: "tools/call", params: { name: "run_query", arguments: { sql: "select 1" } } };
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify([{ ...call, id: 1 }, { ...call, id: 2 }]),
    });
    expect(res.status).toBe(400);
  });

  it("limits queries in flight per user, without affecting other users", async () => {
    const sofie = (await tokens("sofie.lind")).access_token;
    const karen = (await tokens("karen.vinther")).access_token;
    const slow = "select count(*) from cases a, cases b, cases c";
    const results = await Promise.all([
      ask(sofie, slow), ask(sofie, slow), ask(sofie, slow), ask(karen, "select 1"),
    ]);
    const limited = results.slice(0, 3).filter((r) => /Too many queries/.test(r.text));
    expect(limited).toHaveLength(1);
    expect(results[3]).toEqual({ isError: false, text: expect.stringContaining('"ok":true') });
  }, 30_000);

  it("rejects oversized bodies", async () => {
    const t = (await tokens("sofie.lind")).access_token;
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" },
      body: JSON.stringify({ x: "y".repeat(2 * 1024 * 1024) }),
    });
    expect(res.status).toBe(413);
  });
});

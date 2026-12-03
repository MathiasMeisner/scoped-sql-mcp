// The CLI agent's wiring, without an Anthropic API key:
// - the browser login (PKCE) against the real Keycloak, with the test filling in the login form
// - the agent loop against a fake Messages API, to prove the user's token reaches the database
// Requires both containers: npm run db:up

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import Anthropic from "@anthropic-ai/sdk";
import { decodeJwt } from "jose";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgent } from "../src/agent/agent.js";
import { browserLogin } from "../src/agent/login.js";
import { createVerifier } from "../src/auth.js";
import { createHttpServer } from "../src/http.js";
import { loadCatalog } from "../src/sql/catalog.js";

const ISSUER = process.env.OIDC_ISSUER!;

/** Plays the user in the browser: follow the login page, submit the form, follow the redirect. */
async function fillInLoginForm(authUrl: string, username: string, password = "dev-only-password") {
  const cookies: string[] = [];
  const keep = (res: Response) => {
    for (const c of res.headers.getSetCookie()) cookies.push(c.split(";")[0]!);
  };
  const page = await fetch(authUrl, { redirect: "manual" });
  keep(page);
  const html = await page.text();
  const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(html)?.[1];
  if (!action) throw new Error("Keycloak login form not found");
  const submit = await fetch(action.replaceAll("&amp;", "&"), {
    method: "POST",
    redirect: "manual",
    headers: { Cookie: cookies.join("; ") },
    body: new URLSearchParams({ username, password }),
  });
  const location = submit.headers.get("location");
  if (!location) throw new Error(`Login did not redirect (HTTP ${submit.status})`);
  await fetch(location); // the browser landing on our loopback callback
}

describe("browser login (authorization code + PKCE)", () => {
  it("returns an access token for the user who logged in", async () => {
    const tokens = await browserLogin(ISSUER, "scoped-cli", (url) => fillInLoginForm(url, "karen.vinther"));
    const claims = decodeJwt(tokens.access_token);
    expect(claims["preferred_username"]).toBe("karen.vinther");
    expect(claims.aud).toBe("scoped-sql-mcp");
    expect(tokens.refresh_token).toBeTruthy();
  });

  it("sends a PKCE challenge, so a stolen code alone is useless", async () => {
    let seen = "";
    await browserLogin(ISSUER, "scoped-cli", (url) => {
      seen = url;
      return fillInLoginForm(url, "sofie.lind");
    });
    const params = new URL(seen).searchParams;
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(params.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  });
});

describe("agent loop through the MCP server", () => {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  let mcpServer: ReturnType<typeof createHttpServer>;
  let fakeApi: Server;
  let mcpUrl: string;
  let apiUrl: string;
  // What the fake model saw as the tool result, per conversation.
  const toolResults: string[] = [];
  // Every request body the fake model received.
  const requests: { messages: { role: string; content: unknown }[] }[] = [];

  beforeAll(async () => {
    mcpServer = createHttpServer(
      pool,
      await loadCatalog(pool),
      createVerifier({ issuer: ISSUER, audience: "scoped-sql-mcp", usernameClaim: "preferred_username" }),
      { publicUrl: "http://localhost:0", issuer: ISSUER },
    );
    await new Promise<void>((r) => mcpServer.listen(0, "127.0.0.1", r));
    mcpUrl = `http://127.0.0.1:${(mcpServer.address() as AddressInfo).port}/mcp`;

    // A scripted model: first turn asks for one query, second turn answers.
    fakeApi = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw) as { messages: { role: string; content: unknown }[] };
      requests.push(body);
      const last = body.messages.at(-1)!;
      const isToolResult = Array.isArray(last.content) && (last.content as { type: string }[])[0]?.type === "tool_result";
      const content = isToolResult
        ? (toolResults.push(JSON.stringify(last.content)), [{ type: "text", text: "done" }])
        : [{ type: "tool_use", id: "toolu_1", name: "run_query", input: { sql: "select count(*) as n from cases" } }];
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        id: "msg_fake", type: "message", role: "assistant", model: "claude-opus-5-5", content,
        stop_reason: isToolResult ? "end_turn" : "tool_use", stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      }));
    });
    await new Promise<void>((r) => fakeApi.listen(0, "127.0.0.1", r));
    apiUrl = `http://127.0.0.1:${(fakeApi.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => mcpServer.close(() => r()));
    await new Promise<void>((r) => fakeApi.close(() => r()));
    await pool.end();
  });

  async function passwordToken(username: string): Promise<string> {
    const res = await fetch(`${ISSUER}/protocol/openid-connect/token`, {
      method: "POST",
      body: new URLSearchParams({ grant_type: "password", client_id: "scoped-cli", username, password: "dev-only-password" }),
    });
    return ((await res.json()) as { access_token: string }).access_token;
  }

  it("the same scripted question returns each user's own rows", async () => {
    const anthropic = new Anthropic({ apiKey: "test-not-a-real-key", baseURL: apiUrl });
    const counts: Record<string, number> = {};
    for (const user of ["sofie.lind", "karen.vinther"]) {
      const token = await passwordToken(user);
      const agent = createAgent({ mcpUrl, accessToken: async () => token, anthropic });
      const answer = await agent.ask("How many cases are there?");
      expect(answer).toMatchObject({ text: "done", stopReason: "end_turn" });
      expect(answer.toolCalls).toEqual([{ name: "run_query", input: { sql: "select count(*) as n from cases" }, ok: true }]);
      counts[user] = Number(/\[\[\\"(\d+)\\"\]\]/.exec(toolResults.at(-1)!)?.[1]);
    }
    expect(counts["sofie.lind"]).toBe(313);
    expect(counts["karen.vinther"]).toBe(1305);
  });

  // Found in a human test: with plain text history, the model retracted a correct figure from
  // its previous answer because it could no longer see that it came from the database.
  it("keeps the queries behind an earlier answer in the history", async () => {
    const anthropic = new Anthropic({ apiKey: "test-not-a-real-key", baseURL: apiUrl });
    const token = await passwordToken("sofie.lind");
    const agent = createAgent({ mcpUrl, accessToken: async () => token, anthropic });
    await agent.ask("How many cases are there?");
    await agent.ask("And how many of them are open?");
    const followUp = requests.at(-2)!; // first request of the second question
    const earlierAnswer = followUp.messages[1]!;
    expect(earlierAnswer.role).toBe("assistant");
    expect(String(earlierAnswer.content)).toMatch(/queries behind this answer:\n- ran: select count\(\*\) as n from cases/);
  });
});

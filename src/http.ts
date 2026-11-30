import { randomUUID } from "node:crypto";
import { createServer as createHttp, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type pg from "pg";
import { AuthError, type TokenVerifier } from "./auth.js";
import { createServer } from "./server.js";
import type { Catalog } from "./sql/catalog.js";

// One JSON-RPC message with one SQL string. Small on purpose.
const MAX_BODY_BYTES = 64 * 1024;

export interface HttpOptions {
  /** Public base URL of this server, e.g. http://localhost:3100 */
  publicUrl: string;
  issuer: string;
}

/** Sessions per user, so one user cannot fill memory with sessions. */
const MAX_SESSIONS_PER_USER = 5;
const SESSION_IDLE_MS = 10 * 60_000;

interface Session {
  transport: StreamableHTTPServerTransport;
  username: string;
  lastSeen: number;
}

/**
 * MCP over HTTP. Every request carries a bearer token and is verified on its own.
 *
 * Sessions exist for one reason: approval. When a query reads personal data, the server asks
 * the user mid-call, and the answer arrives as a separate request that must reach the same
 * MCP server. A session is bound to the user who opened it, and every request in it must
 * carry a valid token for that same user.
 */
export function createHttpServer(
  pool: pg.Pool,
  catalog: Catalog,
  verifier: TokenVerifier,
  options: HttpOptions,
): Server {
  const sessions = new Map<string, Session>();
  const metadataUrl = `${options.publicUrl}/.well-known/oauth-protected-resource`;
  // RFC 9728: tells an MCP client which authorization server issues tokens for this server.
  const metadata = JSON.stringify({
    resource: `${options.publicUrl}/mcp`,
    authorization_servers: [options.issuer],
    bearer_methods_supported: ["header"],
  });

  function unauthorized(res: ServerResponse, error?: string) {
    const parts = [`Bearer resource_metadata="${metadataUrl}"`];
    if (error) parts.push(`error="invalid_token"`);
    // Connection: close, so an unauthenticated client cannot keep streaming a body to us.
    res.writeHead(401, {
      "WWW-Authenticate": parts.join(", "),
      "Content-Type": "application/json",
      Connection: "close",
    });
    res.end(JSON.stringify({ error: error ?? "Missing bearer token" }));
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = new URL(req.url ?? "/", "http://x").pathname;

    if (req.method === "GET" && path === "/.well-known/oauth-protected-resource") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(metadata);
      return;
    }
    if (path !== "/mcp") {
      res.writeHead(404, { Connection: "close" }).end();
      return;
    }

    // Authenticate before anything else, including the method check.
    const match = /^Bearer ([A-Za-z0-9._~+/=-]+)$/i.exec(req.headers.authorization ?? "");
    if (!match) return unauthorized(res);
    let username: string;
    try {
      username = await verifier.verify(match[1]!);
    } catch (e) {
      if (e instanceof AuthError) return unauthorized(res, e.message);
      throw e;
    }

    const sessionId = req.headers["mcp-session-id"];
    const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    if (sessionId !== undefined) {
      // Unknown, expired or someone else's session: the same 404, so ids cannot be probed.
      // Checked on every request, so a session never outlives the identity that opened it.
      if (!session || session.username !== username) {
        res.writeHead(404, { Connection: "close" }).end();
        return;
      }
      session.lastSeen = Date.now();
      if (req.method === "DELETE") {
        await session.transport.handleRequest(req, res);
        return;
      }
    }
    if (req.method !== "POST") {
      // No standalone SSE stream (GET): server messages only go out while a request is open.
      res.writeHead(405, { Allow: "POST, DELETE", Connection: "close" }).end();
      return;
    }

    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch (e) {
      res.writeHead((e as Error).message === "too large" ? 413 : 400, { Connection: "close" }).end();
      return;
    }
    // No JSON-RPC batches: one request, one message. A batch of thousands of queries in one
    // body was a way around any per-request limit.
    if (Array.isArray(body)) {
      res.writeHead(400, { "Content-Type": "application/json", Connection: "close" });
      res.end(JSON.stringify({ error: "JSON-RPC batches are not supported" }));
      return;
    }

    if (session) {
      await session.transport.handleRequest(req, res, body);
      return;
    }
    if (!isInitializeRequest(body)) {
      res.writeHead(400, { "Content-Type": "application/json", Connection: "close" });
      res.end(JSON.stringify({ error: "Start a session with initialize" }));
      return;
    }
    if ([...sessions.values()].filter((s) => s.username === username).length >= MAX_SESSIONS_PER_USER) {
      res.writeHead(429, { "Content-Type": "application/json", Connection: "close" });
      res.end(JSON.stringify({ error: "Too many open sessions" }));
      return;
    }

    const server = createServer(pool, catalog, username);
    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, { transport, username, lastSeen: Date.now() });
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
      void server.close();
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  // Idle sessions end on their own, so abandoned clients do not pile up in memory.
  const sweep = setInterval(() => {
    const cutoff = Date.now() - SESSION_IDLE_MS;
    for (const s of sessions.values()) if (s.lastSeen < cutoff) void s.transport.close();
  }, 60_000);
  sweep.unref();

  const http = createHttp((req, res) => {
    handle(req, res).catch((e: unknown) => {
      // Never echo internals (or tokens) to the client.
      console.error("request failed:", (e as Error).message);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  // Bound slow clients (Node's defaults are 5 minutes).
  http.requestTimeout = 30_000;
  http.headersTimeout = 10_000;
  http.on("close", () => clearInterval(sweep));
  return http;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      // Over the limit: answer 413 right away and keep draining (without storing) instead of
      // destroying the socket, which would cut the connection before the answer is sent.
      if (size > MAX_BODY_BYTES) reject(new Error("too large"));
      else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

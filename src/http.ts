import { createServer as createHttp, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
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

/**
 * MCP over HTTP, stateless: every POST carries a bearer token, is verified on its own, and
 * gets a fresh MCP server bound to that user. No session state, so one user's identity can
 * never be reused for another request.
 */
export function createHttpServer(
  pool: pg.Pool,
  catalog: Catalog,
  verifier: TokenVerifier,
  options: HttpOptions,
): Server {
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

    if (req.method !== "POST") {
      // Stateless server: no SSE stream (GET) and no sessions to end (DELETE).
      res.writeHead(405, { Allow: "POST", Connection: "close" }).end();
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

    const server = createServer(pool, catalog, username);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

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

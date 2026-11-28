// HTTP entry point: MCP over streamable HTTP, identity from a verified OIDC access token.

import pg from "pg";
import { createVerifier } from "./auth.js";
import { loadHttpConfig } from "./config.js";
import { createHttpServer } from "./http.js";
import { loadCatalogOrExit } from "./sql/catalog.js";

try {
  process.loadEnvFile(".env");
} catch {
  // No .env file: rely on the environment.
}

const config = loadHttpConfig();
const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
const publicUrl = process.env["PUBLIC_URL"] ?? `http://localhost:${config.port}`;
const server = createHttpServer(pool, await loadCatalogOrExit(pool), createVerifier(config.oidc), {
  publicUrl,
  issuer: config.oidc.issuer,
});
server.listen(config.port, config.host, () => {
  console.error(`scoped-sql-mcp: ${publicUrl}/mcp (issuer ${config.oidc.issuer})`);
});

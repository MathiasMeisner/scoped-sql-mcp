// Local entry point: MCP over stdio, identity from DEV_USERNAME.
// stdout belongs to the MCP protocol, so anything else goes to stderr.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import pg from "pg";
import { loadConfig, required } from "./config.js";
import { createServer } from "./server.js";
import { loadCatalogOrExit } from "./sql/catalog.js";

try {
  process.loadEnvFile(".env");
} catch {
  // No .env file: rely on the environment.
}

const config = loadConfig();
const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 5 });
const username = required("DEV_USERNAME");
const server = createServer(pool, await loadCatalogOrExit(pool), username);
await server.connect(new StdioServerTransport());
console.error(`scoped-sql-mcp: stdio, user ${username}`);

// Local entry point: MCP over stdio, identity from DEV_USERNAME.
// stdout belongs to the MCP protocol, so anything else goes to stderr.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import pg from "pg";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";
import { loadCatalog } from "./sql/catalog.js";

try {
  process.loadEnvFile(".env");
} catch {
  // No .env file: rely on the environment.
}

const config = loadConfig();
const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 5 });
const server = createServer(pool, await loadCatalog(pool), config.devUsername);
await server.connect(new StdioServerTransport());
console.error(`scoped-sql-mcp: stdio, user ${config.devUsername}`);

// The MCP tools end to end, through a real MCP client (in-memory transport). Requires the database.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";
import { loadCatalog } from "../src/sql/catalog.js";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const clients: Client[] = [];
afterAll(async () => {
  for (const c of clients) await c.close();
  await pool.end();
});

async function connectAs(username: string): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(pool, await loadCatalog(pool), username).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  clients.push(client);
  return client;
}

function text(r: Awaited<ReturnType<Client["callTool"]>>): string {
  return (r.content as { type: string; text: string }[])[0]!.text;
}

describe("MCP server", () => {
  it("lists the two tools", async () => {
    const c = await connectAs("sofie.lind");
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["describe_schema", "run_query"]);
  });

  it("describe_schema shows tables with comments", async () => {
    const c = await connectAs("sofie.lind");
    const s = text(await c.callTool({ name: "describe_schema", arguments: {} }));
    for (const t of ["customers", "invoices", "cases"]) expect(s).toContain(`## ${t}`);
    expect(s).toMatch(/- customer_id integer/);
  });

  it("describe_schema is empty for an unknown user", async () => {
    const c = await connectAs("no.such.user");
    const s = text(await c.callTool({ name: "describe_schema", arguments: {} }));
    expect(s).toBe("No tables are visible to this user.");
  });

  it("run_query answers differently per user", async () => {
    const sql = "select count(*) as n from cases";
    const agent = JSON.parse(text(await (await connectAs("sofie.lind")).callTool({ name: "run_query", arguments: { sql } })));
    const lead = JSON.parse(text(await (await connectAs("karen.vinther")).callTool({ name: "run_query", arguments: { sql } })));
    const finance = JSON.parse(text(await (await connectAs("birgitte.krag")).callTool({ name: "run_query", arguments: { sql } })));
    expect(Number(agent.rows[0][0])).toBeLessThan(Number(lead.rows[0][0]));
    expect(Number(finance.rows[0][0])).toBe(0);
  });

  it("run_query returns rejections as tool errors", async () => {
    const c = await connectAs("sofie.lind");
    const r = await c.callTool({ name: "run_query", arguments: { sql: "explain select 1" } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/Only SELECT/);
  });
});

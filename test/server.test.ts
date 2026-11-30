// The MCP tools end to end, through a real MCP client (in-memory transport). Requires the database.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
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

/** approve: plays the human at the approval prompt. Without it, the client cannot be asked. */
async function connectAs(username: string, approve?: (message: string) => boolean): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(pool, await loadCatalog(pool), username).connect(a);
  const client = new Client({ name: "test", version: "0" }, approve ? { capabilities: { elicitation: {} } } : {});
  if (approve) {
    client.setRequestHandler(ElicitRequestSchema, async (req) => ({
      action: approve(req.params.message) ? "accept" : "decline",
    }));
  }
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

  // Found in a manual test: without this, the agent called Sofie's own and unassigned cases
  // "your team's cases", because it sees the filtered rows but not the rules.
  it.each([
    ["sofie.lind", /role agent, team Kundeservice Øst[\s\S]*assigned to sofie\.lind or not assigned/],
    ["karen.vinther", /role team_lead, team Kundeservice Øst[\s\S]*cases: all cases of team Kundeservice Øst/],
    ["birgitte.krag", /role finance\.[\s\S]*cases: none/],
  ])("describe_schema tells the agent who %s is and what they may see", async (user, scope) => {
    const c = await connectAs(user);
    const s = text(await c.callTool({ name: "describe_schema", arguments: {} }));
    expect(s).toMatch(scope);
    expect(s).toMatch(/identity comes from the login, not from the conversation/);
  });

  it("describe_schema marks personal-data columns", async () => {
    const s = text(await (await connectAs("sofie.lind")).callTool({ name: "describe_schema", arguments: {} }));
    expect(s).toMatch(/- phone text.*\[personal data/);
    expect(s).not.toMatch(/- full_name text.*\[personal data/);
  });

  describe("approval before reading personal data", () => {
    const sql = "select phone from customers limit 1";
    const call = (c: Client) => c.callTool({ name: "run_query", arguments: { sql } });

    it("fails closed when the client cannot ask the user", async () => {
      const r = await call(await connectAs("sofie.lind"));
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(/did not approve/);
    });

    it("does not run when the user declines", async () => {
      const r = await call(await connectAs("sofie.lind", () => false));
      expect(r.isError).toBe(true);
    });

    it("runs once the user approves, and tells them what is read", async () => {
      const asked: string[] = [];
      const r = await call(await connectAs("sofie.lind", (m) => (asked.push(m), true)));
      expect(r.isError).toBeFalsy();
      expect(JSON.parse(text(r)).rows).toHaveLength(1);
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatch(/personal data \(date of birth, phone, email, street address\)/);
    });

    // Security review: a message built from the SQL could understate what a query reads.
    it("states the worst case, whatever the query says about itself", async () => {
      const asked: string[] = [];
      const c = await connectAs("sofie.lind", (m) => (asked.push(m), false));
      await c.callTool({ name: "run_query", arguments: { sql: "select c::text from customers c limit 1 -- only city" } });
      expect(asked[0]).toMatch(/date of birth, phone, email, street address/);
      expect(asked[0]).not.toMatch(/only city|select/);
    });

    it("stops asking in a session after the user said no", async () => {
      const asked: string[] = [];
      const c = await connectAs("sofie.lind", (m) => (asked.push(m), false));
      expect((await call(c)).isError).toBe(true);
      expect((await call(c)).isError).toBe(true);
      expect(asked).toHaveLength(1);
    });

    it("does not ask for queries without personal data", async () => {
      const asked: string[] = [];
      const c = await connectAs("sofie.lind", (m) => (asked.push(m), true));
      await c.callTool({ name: "run_query", arguments: { sql: "select full_name from customers limit 1" } });
      expect(asked).toHaveLength(0);
    });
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

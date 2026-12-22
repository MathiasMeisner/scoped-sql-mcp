// The second dataset (db/municipality): access rules, hardening and approval, without a model.
// Ground truth comes from the owner connection. Requires the database: npm run db:up

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadDataset } from "../src/datasets/index.js";
import { runAs } from "../src/db/runAs.js";
import { createServer } from "../src/server.js";
import { type Catalog, loadCatalog } from "../src/sql/catalog.js";
import { validateQuery } from "../src/sql/validate.js";

const reader = new pg.Pool({ connectionString: process.env.MUNICIPALITY_DATABASE_URL });
const owner = new pg.Pool({ connectionString: process.env.MUNICIPALITY_OWNER_DATABASE_URL });
const company = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const municipality = loadDataset("municipality");
const TABLES = [...municipality.tables];
const clients: Client[] = [];
let catalog: Catalog;

beforeAll(async () => {
  catalog = await loadCatalog(reader, municipality);
});
afterAll(async () => {
  for (const c of clients) await c.close();
  await Promise.all([reader.end(), owner.end(), company.end()]);
});

async function connectAs(username: string, approve: (message: string) => boolean): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(reader, catalog, username).connect(a);
  const client = new Client({ name: "test", version: "0" }, { capabilities: { elicitation: {} } });
  client.setRequestHandler(ElicitRequestSchema, async (req) => ({
    action: approve(req.params.message) ? "accept" : "decline",
  }));
  await client.connect(b);
  clients.push(client);
  return client;
}

async function call(c: Client, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const r = await c.callTool({ name, arguments: args });
  return (r.content as { text: string }[])[0]!.text;
}

describe("dataset choice", () => {
  it("is company by default, and an unknown name stops the server", () => {
    expect(loadDataset("company").name).toBe("company");
    expect(() => loadDataset("nope")).toThrow(/Unknown DATASET/);
    expect(() => loadDataset("constructor")).toThrow(/Unknown DATASET/);
  });

  it("refuses to start against the other database", async () => {
    await expect(loadCatalog(company, municipality)).rejects.toThrow(/has no table/);
  });

  it("refuses to start against a database without the hardening", async () => {
    // The cluster's own maintenance database: the reader can connect, and nothing is revoked there.
    const url = new URL(process.env.MUNICIPALITY_DATABASE_URL!);
    url.pathname = "/postgres";
    const pool = new pg.Pool({ connectionString: url.href });
    try {
      await expect(loadCatalog(pool, municipality)).rejects.toThrow(/not hardened/);
    } finally {
      await pool.end();
    }
  });

  it("only allows its own tables", async () => {
    expect(await validateQuery("select title from documents", catalog)).toMatchObject({ ok: true });
    expect(await validateQuery("select * from customers", catalog)).toMatchObject({ ok: false });
  });
});

describe("fail closed", () => {
  it.each(TABLES)("no identity and unknown identity see no rows in %s", async (table) => {
    const sql = `select count(*)::int as n from ${table}`;
    expect((await reader.query(sql)).rows[0].n).toBe(0);
    expect((await runAs(reader, "sofie.lind", sql)).rows[0]!["n"]).toBe(0);
  });

  it("every table has row-level security, and the reader cannot write", async () => {
    const r = await owner.query(
      `select relname, relrowsecurity as rls,
              has_table_privilege('mcp_reader', oid, 'INSERT,UPDATE,DELETE,TRUNCATE') as writes
       from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by relname`,
    );
    expect(r.rows.map((x) => x.relname)).toEqual([...TABLES].sort());
    for (const row of r.rows) expect(row).toMatchObject({ rls: true, writes: false });
  });
});

describe("a caseworker sees only the own department's cases", () => {
  it.each([
    ["mette.holm", "BYG-2026-0142", 7],
    ["jonas.friis", "TIL-2026-0031", 6],
    ["lone.dahl", "PER-2026-0009", 3],
  ])("%s sees %s", async (user, caseNumber, documents) => {
    const cases = await runAs(reader, user, "select case_number from cases");
    expect(cases.rows).toEqual([{ case_number: caseNumber }]);
    // Without a join, so the documents and parties policies are tested on their own.
    for (const table of ["documents", "parties"]) {
      const sql = (from: string) => `select t.id from ${table} t ${from} order by t.id`;
      const seen = await runAs(reader, user, sql(""));
      const truth = await owner.query(sql(`join cases c on c.id = t.case_id where c.case_number = '${caseNumber}'`));
      expect(seen.rows, table).toEqual(truth.rows);
      if (table === "documents") expect(seen.rows).toHaveLength(documents);
    }
  });
});

describe("hardening is in place in this database too", () => {
  it.each([
    ["identity", "select set_config('app.username', 'lone.dahl', true)"],
    ["role", "select set_config('role', 'mcp_reader_pii', true)"],
    ["other sessions", "select query from pg_stat_activity"],
    ["cancel", "select pg_cancel_backend(pg_backend_pid())"],
    ["ts_stat", "select * from ts_stat('select to_tsvector(rolname) from pg_roles')"],
    ["query_to_xml", "select query_to_xml('select 1', true, false, '')"],
    ["sleep", "select pg_sleep(0.01)"],
    ["table sizes", "select pg_relation_size('documents'::regclass)"],
    ["cpr", "select cpr from parties"],
    ["whole row", "select to_jsonb(p) from parties p"],
  ])("cannot: %s", async (_name, sql) => {
    await expect(runAs(reader, "mette.holm", sql)).rejects.toThrow(/permission denied/);
  });

  it("neither role can call any function the hardening script revokes", async () => {
    const r = await owner.query(
      `select p.oid::regprocedure::text as f from pg_proc p, unnest(array['mcp_reader', 'mcp_reader_pii']) as role
       where p.pronamespace = 'pg_catalog'::regnamespace
         and (p.proname in ('set_config', 'ts_stat', 'pg_cancel_backend', 'pg_terminate_backend',
                            'pg_relation_size', 'pg_total_relation_size', 'pg_table_size', 'pg_indexes_size')
              or p.proname like 'pg_stat_get%' or p.proname like 'pg_sleep%' or p.proname like '%to_xml%')
         and has_function_privilege(role, p.oid, 'execute')`,
    );
    expect(r.rows).toEqual([]);
  });

  it("cannot create temp tables", async () => {
    const r = await owner.query("select has_database_privilege('mcp_reader', current_database(), 'TEMP') as ok");
    expect(r.rows[0].ok).toBe(false);
  });
});

describe("through the MCP server", () => {
  it("describes this dataset, not the company", async () => {
    const s = await call(await connectAs("mette.holm", () => false), "describe_schema");
    expect(s).toContain("Mette Holm (mette.holm), caseworker in Teknik og Miljø");
    expect(s).toContain("## documents");
    expect(s).toMatch(/- cpr text null .*\[personal data/);
    expect(s).not.toMatch(/customers|invoices/);
  });

  it("asks before reading the parties' personal data", async () => {
    const asked: string[] = [];
    const sql = "select cpr from parties where role = 'neighbour'";
    const yes = await connectAs("mette.holm", (m) => asked.push(m) > 0);
    expect(await call(yes, "run_query", { sql })).toContain("310261-4322");
    expect(asked).toEqual([municipality.approvalMessage]);
    const no = await connectAs("mette.holm", () => false);
    expect(await call(no, "run_query", { sql })).toMatch(/did not approve/);
  });

  it("approval does not widen which rows are visible", async () => {
    const c = await connectAs("mette.holm", () => true);
    const r = await call(c, "run_query", { sql: "select cpr from parties where role = 'employee'" });
    expect(JSON.parse(r).rows).toEqual([]);
  });
});

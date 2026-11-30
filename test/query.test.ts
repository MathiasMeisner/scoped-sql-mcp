// runAgentQuery: validator + RLS + result caps together. Requires the database.

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_BYTES, runAgentQuery as run } from "../src/query.js";
import { type Catalog, loadCatalog } from "../src/sql/catalog.js";

const reader = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const owner = new pg.Pool({ connectionString: process.env.OWNER_DATABASE_URL });
afterAll(async () => {
  await reader.end();
  await owner.end();
});

let catalog: Catalog;
beforeAll(async () => {
  catalog = await loadCatalog(reader);
});
const runAgentQuery = (
  pool: pg.Pool,
  username: string,
  sql: string,
  opts?: { maxRows?: number; personalData?: boolean },
) => run(pool, catalog, username, sql, opts);

const user = "sofie.lind";

describe("personal data (enforced by column privileges)", () => {
  // Every way of reaching a personal-data column must stop at the database: by name, through
  // a whole-row reference, or hidden in an expression the validator has no reason to flag.
  it.each([
    "select phone from customers",
    "select * from customers",
    "select c::text from customers c",
    "select count(*) from customers where date_of_birth < '1960-01-01'",
    "select full_name from customers order by email",
    "select length(street) from customers",
  ])("needs approval: %s", async (sql) => {
    expect(await runAgentQuery(reader, user, sql)).toMatchObject({ ok: false, needsApproval: true });
  });

  it("a whole-row function is stopped too (here already by the validator)", async () => {
    expect(await runAgentQuery(reader, user, "select to_jsonb(c) from customers c")).toMatchObject({ ok: false });
  });

  it("other columns of customers need no approval", async () => {
    const r = await runAgentQuery(reader, user, "select customer_number, full_name, city from customers limit 1");
    expect(r.ok).toBe(true);
  });

  it("once approved, the query runs and is still scoped by RLS", async () => {
    const r = await runAgentQuery(reader, user, "select count(phone) from customers", { personalData: true });
    const team = await owner.query<{ n: string }>(
      `select count(*) as n from customers c join teams t on t.id = c.team_id where t.name = 'Kundeservice Øst'`,
    );
    expect(r.ok && Number(r.rows[0]![0])).toBe(Number(team.rows[0]!.n));
  });

  it("the agent's SQL cannot switch to the personal-data role itself", async () => {
    const r = await runAgentQuery(reader, user, "select set_config('role', 'mcp_reader_pii', true)");
    expect(r.ok).toBe(false);
  });
});

describe("runAgentQuery", () => {
  it("returns columns and rows, still scoped by RLS", async () => {
    const r = await runAgentQuery(reader, user, "select count(*) as n from customers");
    const expected = await owner.query<{ n: string }>(
      `select count(*) as n from customers c join teams t on t.id = c.team_id
       where t.name = 'Kundeservice Øst'`,
    );
    expect(r).toEqual({ ok: true, columns: ["n"], rows: [[expected.rows[0]!.n]], truncated: false });
  });

  it("returns column names for an empty result", async () => {
    const r = await runAgentQuery(reader, user, "select id, city from customers where false");
    expect(r).toEqual({ ok: true, columns: ["id", "city"], rows: [], truncated: false });
  });

  it("returns dates as written, not shifted by the time zone", async () => {
    const r = await runAgentQuery(reader, user, "select date '2025-01-01' as d");
    expect(r).toMatchObject({ ok: true, rows: [["2025-01-01"]] });
  });

  it("caps rows and says so", async () => {
    const r = await runAgentQuery(reader, user, "select id from customers order by id", { maxRows: 5 });
    expect(r.ok && r.rows.length).toBe(5);
    expect(r.ok && r.truncated).toBe(true);
    expect(r.ok && r.note).toMatch(/More than 5 rows/);
  });

  it("keeps the agent's ORDER BY", async () => {
    const r = await runAgentQuery(reader, user, "select id from customers order by id desc", { maxRows: 3 });
    const ids = r.ok ? r.rows.map((x) => Number(x[0])) : [];
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
  });

  it("caps result size in bytes", async () => {
    // Wide rows, so the byte cap is hit before the row cap.
    const r = await runAgentQuery(
      reader,
      "karen.vinther",
      "select k.*, k.description as d2, k.description as d3, c.customer_number, c.full_name, c.city " +
        "from cases k join customers c on c.id = k.customer_id",
      { maxRows: 1000 },
    );
    expect(r.ok && r.note).toMatch(/larger than 256 KB/);
    expect(r.ok && r.rows.length).toBeLessThan(1000);
    expect(r.ok && JSON.stringify(r.rows).length).toBeLessThanOrEqual(MAX_BYTES + 1000);
  });

  // Found by the security reviewer: one value this size crashed the Node process while pg
  // decoded it (ERR_STRING_TOO_LONG, uncatchable). Now Postgres refuses the row.
  const hugeRow = (n: number) =>
    `select string_agg(v, '') from (select '${"x".repeat(1000)}' as v from generate_series(1, ${n})) s`;

  it("refuses a row over the byte cap inside Postgres", async () => {
    const r = await runAgentQuery(reader, user, hugeRow(1000));
    expect(r).toEqual({
      ok: false,
      error: "Row larger than 256 KB (1000002 bytes). Select fewer columns or shorter values.",
    });
  });

  it("survives the 560 MB value that used to crash the process", async () => {
    const r = await runAgentQuery(reader, user, hugeRow(560_000));
    expect(r.ok).toBe(false);
    // ~10 s alone. Failed once in four full runs with 30 s, probably under parallel load
    // (cause not confirmed). 60 s gives room without hiding a real hang.
  }, 60_000);

  it("handles a trailing line comment and semicolon", async () => {
    const r = await runAgentQuery(reader, user, "select 1 as a; -- done");
    expect(r).toMatchObject({ ok: true, rows: [[1]] });
  });

  it("keeps duplicate column names apart", async () => {
    const r = await runAgentQuery(reader, user, "select 1 as id, 2 as id");
    expect(r).toMatchObject({ ok: true, columns: ["id", "id"], rows: [[1, 2]] });
  });

  it("reports rejected queries as errors the agent can read", async () => {
    const r = await runAgentQuery(reader, user, "select * from pg_class");
    expect(r).toEqual({ ok: false, error: "Query rejected: Table not allowed: pg_class" });
  });

  it("reports database errors", async () => {
    const r = await runAgentQuery(reader, user, "select no_such_column from customers");
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/Database error: column "no_such_column" does not exist/);
  });

  it("rejects maxRows outside the cap", async () => {
    expect(await runAgentQuery(reader, user, "select 1", { maxRows: 5000 })).toMatchObject({ ok: false });
  });
});

// The validator is defence in depth on top of RLS and grants. It reads function and column
// names from the database once (loadCatalog), so these tests need the database.

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Catalog, loadCatalog } from "../src/sql/catalog.js";
import { FUNCTIONS, validateQuery as validate } from "../src/sql/validate.js";

const reader = new pg.Pool({ connectionString: process.env.DATABASE_URL });
let catalog: Catalog;
beforeAll(async () => {
  catalog = await loadCatalog(reader);
});
afterAll(() => reader.end());
const validateQuery = (sql: string) => validate(sql, catalog);

async function rejected(sql: string): Promise<string> {
  const r = await validateQuery(sql);
  expect(r.ok, sql).toBe(false);
  return r.ok ? "" : r.reason;
}

describe("accepts normal analytics queries", () => {
  it.each([
    "select count(*) from customers",
    "select c.full_name, count(k.id) from customers c left join cases k on k.customer_id = c.id group by 1 order by 2 desc limit 10",
    "with unpaid as (select customer_id, sum(amount) as total from invoices where paid_on is null group by 1) select * from unpaid",
    "select date_trunc('month', created_at) as m, count(*) from cases group by 1",
    "select extract(year from started_on)::int, count(*) from subscriptions group by 1",
    "select * from customers where team_id = (select id from teams where name = 'Kundeservice Øst')",
    "select rank() over (order by monthly_price desc), name from products",
    "select '2026-01-01'::date + interval '1 month'",
    "select created_at at time zone 'Europe/Copenhagen' from cases",
    "select * from customers where full_name similar to 'A%' or email like 'a!_%' escape '!'",
    "select (date '2026-01-01', date '2026-02-01') overlaps (date '2026-01-15', date '2026-03-01')",
    "select mod(id, 7), power(2, 3), sqrt(16), '12:00'::time from teams",
    "select g.n from generate_series(1, 3) as g(n)",
    "select c.full_name, c.city, t.name from customers c join teams t on t.id = c.team_id",
  ])("%s", async (sql) => {
    expect(await validateQuery(sql)).toMatchObject({ ok: true });
  });

  it("strips a trailing semicolon and keeps non-ASCII text intact", async () => {
    const r = await validateQuery("select 'Øst' as t from teams;  ");
    expect(r).toEqual({ ok: true, statement: "select 'Øst' as t from teams" });
  });
});

describe("rejects", () => {
  it.each([
    ["several statements", "select 1; select 2", /one statement/],
    ["empty input", "  ", /one statement/],
    ["syntax errors", "selec 1", /Syntax error/],
    ["writes", "update customers set city = 'x'", /Only SELECT/],
    ["data-modifying CTE", "with d as (delete from cases returning *) select * from d", /Only SELECT/],
    ["EXPLAIN", "explain select * from customers", /Only SELECT/],
    ["SET", "set app.username = 'karen.vinther'", /Only SELECT/],
    ["SELECT INTO", "select * into stolen from customers", /SELECT INTO/],
    ["FOR UPDATE", "select * from customers for update", /locking/],
    ["system catalogs", "select * from pg_class", /Table not allowed/],
    ["qualified catalogs", "select * from pg_catalog.pg_stats", /Table not allowed/],
    ["information_schema", "select * from information_schema.tables", /Table not allowed/],
    ["catalogs in a subquery", "select (select count(*) from pg_stat_user_tables) from teams", /Table not allowed/],
    ["unknown tables", "select * from secrets", /Table not allowed/],
    ["other schemas", "select * from app.employees", /Table not allowed/],
    ["CTE named like a catalog", "with pg_authid as (select 1) select * from pg_authid", /CTE name/],
    ["set_config", "select set_config('app.username', 'x', true)", /Function not allowed/],
    ["current_setting", "select current_setting('app.username')", /Function not allowed/],
    ["pg_sleep", "select pg_sleep(10)", /Function not allowed/],
    ["file access", "select pg_read_file('/etc/passwd')", /Function not allowed/],
    ["schema-qualified functions", "select app.my_role()", /Function not allowed/],
    ["functions in FROM", "select * from pg_ls_dir('.')", /Function not allowed/],
    ["reg* casts", "select 'pg_authid'::regclass", /Type not allowed/],
    ["reg* casts via CAST", "select cast('pg_authid' as regclass)", /Type not allowed/],
    ["catalogs in a UNION arm", "select name from teams union select relname from pg_class", /Table not allowed/],
    ["reg* casts in a UNION arm", "select 1 union all select 'pg_authid'::regclass::oid::int", /Type not allowed/],
    ["a CTE named like another relation (scope trick)", "select * from (with customers_id_seq as (select 1) select 1) a, customers_id_seq", /CTE name/],
    ["system columns", "select ctid, xmin from customers", /System column/],
    ["qualified system columns", "select c.xmax from customers c", /System column/],
    ["TABLESAMPLE", "select * from customers tablesample bernoulli (10)", /TABLESAMPLE/],
  ])("%s", async (_name, sql, reason) => {
    expect(await rejected(sql)).toMatch(reason);
  });
});

// Postgres "functional notation": x.f is the same as f(x) when x has no column f. Found by the
// security reviewer: with a scalar alias (concat('...') t) or a parenthesised value this calls
// any one-argument function, which the FuncCall allowlist never sees.
describe("functional notation (x.f == f(x))", () => {
  it.each([
    ["on a FROM function alias", "select t.to_regclass from concat('pg_authid') t"],
    ["chained", "select (t.to_regclass).pg_relation_size from concat('pg_class') t"],
    ["running SQL via ts_stat", "select t.ts_stat from concat('select 1') t"],
    ["on a parenthesised value", "select ('pg_class'::text).to_regclass"],
    ["on a table alias", "select c.row_to_json from customers c"],
    ["with an alias of the same name elsewhere", "select c.row_to_json from customers c, (select 1 as row_to_json) z"],
    ["sleeping", "select g.pg_sleep from generate_series(1, 1) g"],
  ])("rejects %s", async (_name, sql) => {
    expect(await rejected(sql)).toMatch(/called as \./);
  });

  // Column names of the app tables that are also function names are let through, since on
  // those tables they resolve as columns. On another relation they would call the function,
  // so the list is pinned: a new column with a function's name has to be looked at.
  it("only lets through reviewed column names that are also function names", () => {
    const overlap = [...catalog.columnNames]
      .filter((c) => catalog.functionNames.has(c) && !FUNCTIONS.has(c))
      .sort();
    expect(overlap).toEqual(REVIEWED_OVERLAP);
  });
});

// name(text): converts text to the "name" type. Harmless.
const REVIEWED_OVERLAP = ["name"];

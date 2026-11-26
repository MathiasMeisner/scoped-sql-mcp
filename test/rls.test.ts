// Proves the access rules in db/init/03_security.sql without any AI involved.
// Expected values are computed with the owner connection (bypasses RLS), so the tests
// check "the reader sees exactly the rows it should", not hard-coded numbers.
// Requires the database: npm run db:up

import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { runAs } from "../src/db/runAs.js";

const reader = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const owner = new pg.Pool({ connectionString: process.env.OWNER_DATABASE_URL });
// One connection, so "the next call" is guaranteed to reuse the previous call's session.
const single = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });

afterAll(async () => {
  await reader.end();
  await owner.end();
  await single.end();
});

const TABLES = ["teams", "employees", "products", "customers", "subscriptions", "invoices", "cases"];

async function ownerCount(sql: string, params: unknown[] = []): Promise<number> {
  const r = await owner.query<{ n: string }>(sql, params);
  return Number(r.rows[0]!.n);
}

async function countAs(username: string, sql: string, params: unknown[] = []): Promise<number> {
  const r = await runAs<{ n: string }>(reader, username, sql, params);
  return Number(r.rows[0]!.n);
}

const TEAM_CUSTOMERS = `
  select count(*) as n from customers c join teams t on t.id = c.team_id where t.name = $1`;
const TEAM_INVOICES = `
  select count(*) as n from invoices i
  join customers c on c.id = i.customer_id join teams t on t.id = c.team_id where t.name = $1`;
const TEAM_CASES = `
  select count(*) as n from cases k
  join customers c on c.id = k.customer_id join teams t on t.id = c.team_id where t.name = $1`;
const AGENT_CASES = `
  select count(*) as n from cases k
  join customers c on c.id = k.customer_id join teams t on t.id = c.team_id
  where t.name = $1
    and (k.assigned_to = (select id from employees where username = $2) or k.assigned_to is null)`;

describe("fail closed", () => {
  it.each(TABLES)("no identity sees no rows in %s", async (table) => {
    const r = await reader.query<{ n: string }>(`select count(*) as n from ${table}`);
    expect(Number(r.rows[0]!.n)).toBe(0);
  });

  it.each(TABLES)("unknown user sees no rows in %s", async (table) => {
    expect(await countAs("no.such.user", `select count(*) as n from ${table}`)).toBe(0);
  });

  it("identity does not leak to the next user of a pooled connection", async () => {
    await runAs(reader, "karen.vinther", "select 1");
    const r = await reader.query<{ n: string }>("select count(*) as n from cases");
    expect(Number(r.rows[0]!.n)).toBe(0);
  });
});

describe("agent (sofie.lind, Kundeservice Øst)", () => {
  const user = "sofie.lind";
  const team = "Kundeservice Øst";

  it("sees exactly the customers of own team", async () => {
    const expected = await ownerCount(TEAM_CUSTOMERS, [team]);
    expect(expected).toBeGreaterThan(0);
    expect(await countAs(user, "select count(*) as n from customers")).toBe(expected);
  });

  it("cannot see a customer from another team, even by id", async () => {
    const other = await owner.query<{ id: number }>(
      `select c.id from customers c join teams t on t.id = c.team_id
       where t.name = 'Kundeservice Vest' order by c.id limit 1`,
    );
    const id = other.rows[0]!.id;
    expect(await countAs(user, "select count(*) as n from customers where id = $1", [id])).toBe(0);
  });

  it("sees exactly the invoices of own team", async () => {
    expect(await countAs(user, "select count(*) as n from invoices")).toBe(
      await ownerCount(TEAM_INVOICES, [team]),
    );
  });

  it("sees only own and unassigned cases in own team", async () => {
    const expected = await ownerCount(AGENT_CASES, [team, user]);
    expect(expected).toBeGreaterThan(0);
    expect(await countAs(user, "select count(*) as n from cases")).toBe(expected);
    expect(expected).toBeLessThan(await ownerCount(TEAM_CASES, [team]));
  });

  it("a join cannot widen access", async () => {
    const viaJoin = await countAs(
      user,
      "select count(*) as n from cases k join customers c on c.id = k.customer_id",
    );
    expect(viaJoin).toBe(await ownerCount(AGENT_CASES, [team, user]));
  });
});

describe("team lead (karen.vinther, Kundeservice Øst)", () => {
  it("sees all cases of own team and nothing else", async () => {
    expect(await countAs("karen.vinther", "select count(*) as n from cases")).toBe(
      await ownerCount(TEAM_CASES, ["Kundeservice Øst"]),
    );
  });

  it("sees the same customers as the team's agents", async () => {
    expect(await countAs("karen.vinther", "select count(*) as n from customers")).toBe(
      await ownerCount(TEAM_CUSTOMERS, ["Kundeservice Øst"]),
    );
  });

  it("sees exactly the subscriptions of own team", async () => {
    expect(await countAs("karen.vinther", "select count(*) as n from subscriptions")).toBe(
      await ownerCount(
        `select count(*) as n from subscriptions s
         join customers c on c.id = s.customer_id join teams t on t.id = c.team_id
         where t.name = $1`,
        ["Kundeservice Øst"],
      ),
    );
  });
});

describe("team lead (helle.bach, Erhverv)", () => {
  it("sees only business customers", async () => {
    expect(
      await countAs("helle.bach", "select count(*) as n from customers where segment <> 'business'"),
    ).toBe(0);
    expect(await countAs("helle.bach", "select count(*) as n from customers")).toBe(
      await ownerCount(TEAM_CUSTOMERS, ["Erhverv"]),
    );
  });
});

describe("finance (birgitte.krag)", () => {
  const user = "birgitte.krag";

  it.each(["customers", "subscriptions", "invoices"])("sees all rows in %s", async (table) => {
    expect(await countAs(user, `select count(*) as n from ${table}`)).toBe(
      await ownerCount(`select count(*) as n from ${table}`),
    );
  });

  it("sees no cases", async () => {
    expect(await countAs(user, "select count(*) as n from cases")).toBe(0);
  });
});

describe("bypass attempts", () => {
  const user = "sofie.lind";

  it("cannot change identity with set_config", async () => {
    await expect(
      runAs(reader, user, "select set_config('app.username', 'karen.vinther', true)"),
    ).rejects.toThrow(/permission denied/);
  });

  it("cannot change role with set_config", async () => {
    await expect(
      runAs(reader, user, "select set_config('role', 'scoped_owner', true)"),
    ).rejects.toThrow(/permission denied/);
  });

  it("cannot send several statements in one call", async () => {
    await expect(
      runAs(
        reader,
        user,
        "select 1; set local app.username = 'karen.vinther'; select count(*) from cases",
      ),
    ).rejects.toThrow(/multiple commands/);
  });

  it("cannot write", async () => {
    await expect(
      runAs(reader, user, "update customers set city = 'x' where id = 1"),
    ).rejects.toThrow(/read-only transaction/);
  });

  it("cannot create temp tables", async () => {
    await expect(runAs(reader, user, "create temp table t (a int)")).rejects.toThrow();
  });

  it("cannot read column statistics of protected tables via pg_stats", async () => {
    expect(
      await countAs(user, "select count(*) as n from pg_stats where tablename = 'customers'"),
    ).toBe(0);
  });

  it("long queries are cancelled by the statement timeout", async () => {
    await expect(
      runAs(reader, user, "select count(*) from generate_series(1, 1e9)", [], { timeoutMs: 200 }),
    ).rejects.toThrow(/statement timeout/);
  });

  it("rejects a malformed username before it reaches SQL", async () => {
    await expect(runAs(reader, "x'; reset all; --", "select 1")).rejects.toThrow(/Invalid username/);
  });

  it("rejects a timeout above the cap", async () => {
    await expect(runAs(reader, user, "select 1", [], { timeoutMs: 60_000 })).rejects.toThrow(
      /Invalid timeout/,
    );
  });

  it("has no write privileges at all, independent of read-only transactions", async () => {
    for (const table of TABLES) {
      const r = await owner.query<{ ok: boolean }>(
        "select has_table_privilege('mcp_reader', $1, 'INSERT,UPDATE,DELETE,TRUNCATE') as ok",
        [table],
      );
      expect(r.rows[0]!.ok, table).toBe(false);
    }
  });

  it("functions added to the app schema later are not executable by default", async () => {
    const c = await owner.connect();
    try {
      await c.query("begin");
      await c.query("create function app.probe() returns int language sql as 'select 1'");
      const r = await c.query<{ ok: boolean }>(
        "select has_function_privilege('mcp_reader', 'app.probe()', 'execute') as ok",
      );
      expect(r.rows[0]!.ok).toBe(false);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});

describe("isolation between users (shared mcp_reader role)", () => {
  it("cannot read other sessions' query text", async () => {
    await expect(
      runAs(reader, "sofie.lind", "select query from pg_stat_activity"),
    ).rejects.toThrow(/permission denied/);
  });

  it("cannot cancel or terminate other sessions", async () => {
    await expect(
      runAs(reader, "sofie.lind", "select pg_cancel_backend(pg_backend_pid())"),
    ).rejects.toThrow(/permission denied/);
    await expect(
      runAs(reader, "sofie.lind", "select pg_terminate_backend(pg_backend_pid())"),
    ).rejects.toThrow(/permission denied/);
  });

  it("session advisory locks do not survive the call", async () => {
    await runAs(single, "sofie.lind", "select pg_advisory_lock(4242)");
    const held = await ownerCount(
      "select count(*) as n from pg_locks where locktype = 'advisory' and objid = 4242",
    );
    expect(held).toBe(0);
  });

  it("prepared statements do not survive the call", async () => {
    await runAs(single, "sofie.lind", "prepare leftover as select 1");
    await expect(runAs(single, "birgitte.krag", "execute leftover")).rejects.toThrow(
      /does not exist/,
    );
  });

  // Found by the security reviewer: these were reachable through functional notation (t.f),
  // which the validator did not see. Tested here without the validator: the grant is the barrier.
  it.each([
    ["ts_stat runs arbitrary SQL", "select * from ts_stat('select to_tsvector(rolname) from pg_roles')"],
    ["query_to_xml runs arbitrary SQL", "select query_to_xml('select 1', true, false, '')"],
    ["other sessions' query text", "select pg_stat_get_backend_activity(1)"],
    ["table statistics", "select pg_stat_get_live_tuples('customers'::regclass)"],
    ["table sizes", "select pg_relation_size('customers'::regclass)"],
    ["sleep", "select pg_sleep(0.01)"],
  ])("cannot call: %s", async (_name, sql) => {
    await expect(runAs(reader, "sofie.lind", sql)).rejects.toThrow(/permission denied/);
  });

  it("temp file usage is capped", async () => {
    const r = await runAs<{ v: string }>(
      reader,
      "sofie.lind",
      "select current_setting('temp_file_limit') as v",
    );
    expect(r.rows[0]!.v).toBe("100MB");
  });
});

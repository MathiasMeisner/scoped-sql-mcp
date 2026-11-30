import type pg from "pg";

// Usernames come from a verified token, but are still checked before they reach SQL.
const USERNAME = /^[a-z0-9._-]{1,64}$/;
const MAX_TIMEOUT_MS = 30_000;

export interface RunAsOptions {
  /** Statement timeout for this query. */
  timeoutMs?: number;
  /** Run as mcp_reader_pii. Only after the user approved the query, or for test ground truth. */
  personalData?: boolean;
}

/**
 * Run fn inside a read-only transaction scoped to one user. Row access is decided by RLS.
 *
 * - Identity is set with SET LOCAL, so it ends with the transaction and never
 *   leaks to the next user of a pooled connection.
 * - Always rolled back, then DISCARD ALL.
 */
export async function withUser<T>(
  pool: pg.Pool,
  username: string,
  options: RunAsOptions,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  if (!USERNAME.test(username)) {
    throw new Error("Invalid username");
  }
  const timeoutMs = options.timeoutMs ?? 5000;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error("Invalid timeout");
  }

  const client = await pool.connect();
  try {
    await client.query("begin read only");
    // SET cannot take bind parameters. The username is validated above and escaped here.
    await client.query(`set local app.username = ${client.escapeLiteral(username)}`);
    await client.query(`set local statement_timeout = ${timeoutMs}`);
    // Danish company: a literal like '2026-10-01' means Danish midnight, not UTC.
    await client.query("set local timezone = 'Europe/Copenhagen'");
    // Only after the user approved this query (see server.ts). Ends with the transaction.
    if (options.personalData === true) await client.query("set local role mcp_reader_pii");
    return await fn(client);
  } finally {
    // Rollback ends the transaction. DISCARD ALL clears what survives it on a pooled
    // connection: session advisory locks, prepared statements, session-level settings.
    const clean = await client
      .query("rollback")
      .then(() => client.query("discard all"))
      .then(
        () => true,
        () => false,
      );
    // Destroy the connection if it could not be returned to a clean state.
    client.release(!clean);
  }
}

/**
 * Run one SQL statement as a given user (see withUser).
 * Extended query protocol, so the statement cannot smuggle in a second one
 * (the simple protocol, which pg uses when there are no parameters, allows "a; b").
 */
export async function runAs<R extends pg.QueryResultRow = pg.QueryResultRow>(
  pool: pg.Pool,
  username: string,
  sql: string,
  params: unknown[] = [],
  options: RunAsOptions = {},
): Promise<pg.QueryResult<R>> {
  return withUser(pool, username, options, (client) => {
    // queryMode exists at runtime (pg >= 8.12) but is missing from @types/pg.
    const query: pg.QueryConfig & { queryMode: "extended" } = {
      text: sql,
      values: params,
      queryMode: "extended",
    };
    return client.query<R>(query);
  });
}

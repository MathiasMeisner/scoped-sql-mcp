import pg from "pg";
import Cursor from "pg-cursor";
import { withUser } from "./db/runAs.js";
import type { Catalog } from "./sql/catalog.js";
import { validateQuery } from "./sql/validate.js";

export const DEFAULT_MAX_ROWS = 200;
export const MAX_ROWS_CAP = 1000;
/** Upper bound on the JSON size of returned rows, so one answer cannot flood the agent's context. */
export const MAX_BYTES = 256 * 1024;
/** Rows fetched per round trip. Bounds memory in this process to one batch past MAX_BYTES. */
const BATCH = 20;

// Dates and timestamps as Postgres prints them. Parsing to a JS Date and back to JSON shifts
// a date by the local UTC offset (2025-01-01 became "2024-12-31T23:00:00.000Z").
const AS_TEXT = new Set([1082 /* date */, 1114 /* timestamp */, 1184 /* timestamptz */]);
const types = {
  getTypeParser: ((oid: number, format?: "text" | "binary") =>
    AS_TEXT.has(oid) ? (v: string) => v : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser,
};

export type QueryResult =
  | { ok: true; columns: string[]; rows: unknown[][]; truncated: boolean; note?: string }
  | { ok: false; error: string; needsApproval?: true };

/**
 * The one path for agent SQL: validate, run as the user under RLS, cap the result.
 * Errors from the validator and from Postgres come back as { ok: false } so the agent can
 * correct its query.
 */
export async function runAgentQuery(
  pool: pg.Pool,
  catalog: Catalog,
  username: string,
  sql: string,
  options: { maxRows?: number; personalData?: boolean } = {},
): Promise<QueryResult> {
  const maxRows = options.maxRows ?? DEFAULT_MAX_ROWS;
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > MAX_ROWS_CAP) {
    return { ok: false, error: `maxRows must be between 1 and ${MAX_ROWS_CAP}.` };
  }

  const v = await validateQuery(sql, catalog);
  if (!v.ok) return { ok: false, error: `Query rejected: ${v.reason}` };

  // Fetch one row more than the limit to know whether there were more. The newlines keep a
  // trailing "-- comment" from swallowing the wrapper. The statement is a single validated
  // SELECT, so wrapping it as a subquery is valid SQL.
  //
  // A row larger than MAX_BYTES fails inside Postgres and never reaches this process: one
  // huge value (string_agg of 560 MB) crashed Node while decoding, before any check in JS.
  // Casting a non-constant string to int is how plain SQL raises an error.
  const wrapped =
    `select q.* from (\n${v.statement}\n) as q\n` +
    `where (case when octet_length(q::text) > ${MAX_BYTES} then ` +
    `('row larger than ${MAX_BYTES / 1024} KB: ' || octet_length(q::text) || ' bytes')::int end) is null\n` +
    `limit ${maxRows + 1}`;
  // Cheap insurance that wrapping did not change what the query means.
  const w = await validateQuery(wrapped, catalog);
  if (!w.ok) return { ok: false, error: `Query rejected after wrapping: ${w.reason}` };

  try {
    return await withUser(pool, username, { personalData: options.personalData === true }, (client) =>
      readCapped(client, wrapped, maxRows),
    );
  } catch (e) {
    const message = (e as Error).message;
    // The reader has no rights on the personal-data columns (see the dataset's security SQL).
    // Matches Postgres's English message. If the server language changed, no prompt would
    // appear and the query would simply fail: closed, not open.
    if ((e as { code?: string }).code === "42501" && message === `permission denied for table ${catalog.dataset.personalDataTable}`) {
      if (options.personalData === true) return { ok: false, error: `Database error: ${message}` };
      return { ok: false, error: "This query reads personal data.", needsApproval: true };
    }
    const tooBig = /"row larger than \d+ KB: (\d+) bytes"/.exec(message);
    if (tooBig) {
      return {
        ok: false,
        error: `Row larger than ${MAX_BYTES / 1024} KB (${tooBig[1]} bytes). Select fewer columns or shorter values.`,
      };
    }
    return { ok: false, error: `Database error: ${message}` };
  }
}

/** One cursor batch. The callback form also gives the field names (the promise form does not). */
// After the last row, pg-cursor calls back without a result, so fields may be missing.
function readBatch(cursor: Cursor<unknown[]>, n: number): Promise<{ rows: unknown[][]; fields?: string[] }> {
  return new Promise((resolve, reject) =>
    cursor.read(n, (err, rows, result?: pg.QueryResult) =>
      err ? reject(err) : resolve({ rows, fields: result?.fields.map((f) => f.name) }),
    ),
  );
}

/** Read through a cursor and stop at maxRows or MAX_BYTES, without buffering the rest. */
async function readCapped(client: pg.PoolClient, sql: string, maxRows: number): Promise<QueryResult> {
  const cursor = client.query(new Cursor<unknown[]>(sql, [], { rowMode: "array", types }));
  const rows: unknown[][] = [];
  let bytes = 0;
  let columns: string[] = [];
  let note: string | undefined;
  try {
    while (note === undefined) {
      const batch = await readBatch(cursor, BATCH);
      columns = batch.fields ?? columns;
      if (batch.rows.length === 0) break;
      for (const row of batch.rows) {
        if (rows.length === maxRows) {
          note = `More than ${maxRows} rows. Aggregate or filter, or add LIMIT/ORDER BY.`;
          break;
        }
        bytes += JSON.stringify(row).length;
        if (bytes > MAX_BYTES) {
          note = `Result larger than ${MAX_BYTES / 1024} KB, cut after ${rows.length} rows. Select fewer columns or rows.`;
          break;
        }
        rows.push(row);
      }
    }
    return { ok: true, columns, rows, truncated: note !== undefined, ...(note ? { note } : {}) };
  } finally {
    await cursor.close();
  }
}

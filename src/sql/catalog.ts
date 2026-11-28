import type pg from "pg";
import { TABLES } from "./validate.js";

/** Names the validator needs from the database. Loaded once at startup. */
export interface Catalog {
  /** Every function name in pg_catalog and public, to spot x.f calls (functional notation). */
  functionNames: Set<string>;
  /** Real column names of the app tables. x.col on these is a column, never rejected. */
  columnNames: Set<string>;
  /** Every table, view and sequence in public, so a CTE cannot borrow one of their names. */
  relationNames: Set<string>;
}

/** For entry points: a readable hint instead of a stack trace when Postgres is not running. */
export async function loadCatalogOrExit(pool: pg.Pool): Promise<Catalog> {
  try {
    return await loadCatalog(pool);
  } catch (e) {
    if ((e as { code?: string }).code === "ECONNREFUSED") {
      console.error("Cannot reach Postgres. Is it running? Start it with: npm run db:up");
      process.exit(1);
    }
    throw e;
  }
}

// Fixed server SQL, no identity needed: pg_proc and pg_attribute are readable by any role.
export async function loadCatalog(pool: pg.Pool): Promise<Catalog> {
  const fns = await pool.query<{ name: string }>(
    `select distinct proname as name from pg_proc
     where pronamespace in ('pg_catalog'::regnamespace, 'public'::regnamespace)`,
  );
  const cols = await pool.query<{ name: string }>(
    `select distinct a.attname as name from pg_attribute a
     join pg_class c on c.oid = a.attrelid and c.relnamespace = 'public'::regnamespace
     where c.relname = any($1) and a.attnum > 0 and not a.attisdropped`,
    [[...TABLES]],
  );
  const rels = await pool.query<{ name: string }>(
    `select relname as name from pg_class where relnamespace = 'public'::regnamespace`,
  );
  return {
    functionNames: new Set(fns.rows.map((r) => r.name)),
    columnNames: new Set(cols.rows.map((r) => r.name)),
    relationNames: new Set(rels.rows.map((r) => r.name)),
  };
}

import type pg from "pg";
import { type Dataset, loadDataset } from "../datasets/index.js";

/** The dataset, and the names the validator needs from its database. Loaded once at startup. */
export interface Catalog {
  dataset: Dataset;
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
export async function loadCatalog(pool: pg.Pool, dataset: Dataset = loadDataset()): Promise<Catalog> {
  // Found in a security review: if db/shared/hardening.sql did not run, everything else looks
  // normal, but a query could change its own identity. So refuse to start.
  const open = await pool.query<{ open: boolean }>(
    "select has_function_privilege('pg_catalog.set_config(text,text,boolean)', 'execute') as open",
  );
  if (open.rows[0]!.open) {
    throw new Error("The database is not hardened (db/shared/hardening.sql). Create it again: npm run db:reset");
  }
  const fns = await pool.query<{ name: string }>(
    `select distinct proname as name from pg_proc
     where pronamespace in ('pg_catalog'::regnamespace, 'public'::regnamespace)`,
  );
  const cols = await pool.query<{ name: string }>(
    `select distinct a.attname as name from pg_attribute a
     join pg_class c on c.oid = a.attrelid and c.relnamespace = 'public'::regnamespace
     where c.relname = any($1) and a.attnum > 0 and not a.attisdropped`,
    [[...dataset.tables]],
  );
  const rels = await pool.query<{ name: string }>(
    `select relname as name from pg_class where relnamespace = 'public'::regnamespace`,
  );
  const relationNames = new Set(rels.rows.map((r) => r.name));
  const missing = [...dataset.tables].filter((t) => !relationNames.has(t));
  if (missing.length > 0) {
    throw new Error(`DATASET is ${dataset.name}, but DATABASE_URL has no table: ${missing.join(", ")}`);
  }
  return {
    dataset,
    functionNames: new Set(fns.rows.map((r) => r.name)),
    columnNames: new Set(cols.rows.map((r) => r.name)),
    relationNames,
  };
}

import { parse } from "libpg-query";
import type { Catalog } from "./catalog.js";

// Static checks on the agent's SQL, using the real Postgres parser (no regex guessing).
// This is defence in depth: row access is enforced by RLS and grants in the database.
// The validator narrows what a query can touch: one SELECT, only the app tables,
// only allowlisted functions and types, no system catalogs, no EXPLAIN or SET.
// The database is the real barrier: dangerous functions are revoked there too
// (db/init/03_security.sql), because SQL has more ways to call a function than FuncCall.

export const TABLES = new Set([
  "teams",
  "employees",
  "products",
  "customers",
  "subscriptions",
  "invoices",
  "cases",
]);

// Names as they appear in the parse tree (keyword syntax like EXTRACT or SUBSTRING
// becomes a pg_catalog function).
export const FUNCTIONS = new Set([
  // aggregates
  "count", "sum", "avg", "min", "max", "string_agg", "array_agg", "bool_and", "bool_or",
  "percentile_cont", "percentile_disc", "mode", "stddev", "stddev_samp", "stddev_pop",
  "variance", "var_samp", "var_pop", "json_agg",
  // window
  "row_number", "rank", "dense_rank", "percent_rank", "cume_dist", "ntile", "lag", "lead",
  "first_value", "last_value",
  // dates
  "date_trunc", "date_part", "extract", "age", "make_date", "make_interval", "to_char",
  "to_date", "date_bin", "now", "generate_series", "justify_interval", "timezone", "overlaps",
  // numbers
  "round", "floor", "ceil", "ceiling", "abs", "trunc", "greatest", "least", "mod", "power",
  "sqrt",
  // text
  "lower", "upper", "initcap", "length", "char_length", "btrim", "ltrim", "rtrim",
  "concat", "concat_ws", "substring", "substr", "left", "right", "replace", "split_part",
  "position", "strpos", "starts_with", "octet_length", "like_escape", "similar_to_escape",
  // arrays
  "string_to_array", "array_length", "unnest",
]);

// Explicit casts. Excludes reg* types, which look up catalog objects by name.
export const TYPES = new Set([
  "int2", "int4", "int8", "smallint", "integer", "int", "bigint", "numeric", "decimal",
  "float4", "float8", "real", "text", "varchar", "bpchar", "char", "date", "timestamp",
  "timestamptz", "interval", "bool", "boolean", "time", "timetz",
]);

const SYSTEM_COLUMNS = new Set(["ctid", "xmin", "xmax", "cmin", "cmax", "tableoid"]);

export type Validation = { ok: true; statement: string } | { ok: false; reason: string };

type Node = Record<string, unknown>;

// Most nodes are wrapped with their type ({"RangeVar": {...}}), but some fields hold a node
// of a fixed type unwrapped, e.g. TypeCast.typeName or the arms of a UNION.
const UNWRAPPED: Record<string, string> = {
  typeName: "TypeName",
  datatype: "TypeName",
  ofTypename: "TypeName",
  returnType: "TypeName",
  storedtype: "TypeName",
  larg: "SelectStmt",
  rarg: "SelectStmt",
  relation: "RangeVar",
  rel: "RangeVar",
};

/** Call visit(type, node) for every node in the parse tree, e.g. ("RangeVar", {...}). */
function walk(value: unknown, visit: (type: string, node: Node) => void): void {
  if (Array.isArray(value)) {
    for (const v of value) walk(v, visit);
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (child !== null && typeof child === "object" && !Array.isArray(child)) {
        const type = /^[A-Z]/.test(key) ? key : UNWRAPPED[key];
        if (type) visit(type, child as Node);
        // Belt and braces: anything shaped like a table reference is checked as one.
        else if ("relname" in child) visit("RangeVar", child as Node);
      }
      walk(child, visit);
    }
  }
}

/** ["pg_catalog", "count"] from a list of {String: {sval}} nodes. */
function names(list: unknown): string[] {
  return ((list as Node[] | undefined) ?? []).map(
    (n) => ((n["String"] as Node | undefined)?.["sval"] as string | undefined) ?? "",
  );
}

class Rejected extends Error {}

function reject(reason: string): never {
  throw new Rejected(reason);
}

/**
 * Validate one query from the agent. On success, returns the statement text without a
 * trailing semicolon, so the caller can wrap it (for the row limit).
 */
export async function validateQuery(sql: string, catalog: Catalog): Promise<Validation> {
  let tree;
  try {
    tree = await parse(sql);
  } catch (e) {
    return { ok: false, reason: `Syntax error: ${(e as Error).message}` };
  }

  try {
    const stmts = tree.stmts ?? [];
    if (stmts.length !== 1) reject("Exactly one statement is allowed.");
    const raw = stmts[0]!;
    if (!raw.stmt || !("SelectStmt" in raw.stmt)) reject("Only SELECT queries are allowed.");

    // CTE names may be referenced like tables, but the check below is not scope-aware: outside
    // its WITH, the name resolves through search_path instead. So a CTE may not share its
    // name with any other relation that could be found there (pg_catalog, public).
    const ctes = new Set<string>();
    walk(tree, (type, node) => {
      if (type === "CommonTableExpr") {
        const name = node["ctename"] as string;
        if (name.startsWith("pg_") || (catalog.relationNames.has(name) && !TABLES.has(name))) {
          reject(`CTE name not allowed: ${name}`);
        }
        ctes.add(name);
      }
    });

    walk(tree, (type, node) => {
      if (type.endsWith("Stmt") && type !== "SelectStmt") {
        reject("Only SELECT queries are allowed (no data-modifying CTEs).");
      }
      switch (type) {
        case "SelectStmt":
          if (node["intoClause"]) reject("SELECT INTO is not allowed.");
          if (node["lockingClause"]) reject("Row locking (FOR UPDATE/SHARE) is not allowed.");
          break;
        case "RangeVar": {
          const schema = node["schemaname"] as string | undefined;
          const rel = node["relname"] as string;
          if (node["catalogname"]) reject("Cross-database references are not allowed.");
          const known = schema === undefined ? TABLES.has(rel) || ctes.has(rel)
            : schema === "public" && TABLES.has(rel);
          if (!known) reject(`Table not allowed: ${schema ? `${schema}.` : ""}${rel}`);
          break;
        }
        case "FuncCall": {
          const parts = names(node["funcname"]);
          const fn = parts[parts.length - 1]!;
          const schemaOk = parts.length === 1 || (parts.length === 2 && parts[0] === "pg_catalog");
          if (!schemaOk || !FUNCTIONS.has(fn)) reject(`Function not allowed: ${parts.join(".")}`);
          break;
        }
        case "TypeName": {
          const parts = names(node["names"]);
          const t = parts[parts.length - 1]!;
          const schemaOk = parts.length === 1 || (parts.length === 2 && parts[0] === "pg_catalog");
          if (!schemaOk || !TYPES.has(t)) reject(`Type not allowed: ${parts.join(".")}`);
          break;
        }
        // Functional notation: x.f means f(x) when x has no column f. Reject a field name
        // that is a function outside the allowlist, unless it is a real column of the app
        // tables (then Postgres resolves it as the column on those tables).
        case "ColumnRef":
        case "A_Indirection": {
          const fields = names(type === "ColumnRef" ? node["fields"] : node["indirection"]);
          const attrs = type === "ColumnRef" ? fields.slice(1) : fields;
          // System columns reveal row placement and transaction activity of hidden rows.
          for (const f of fields) {
            if (SYSTEM_COLUMNS.has(f)) reject(`System column not allowed: ${f}`);
          }
          for (const f of attrs) {
            if (f && catalog.functionNames.has(f) && !FUNCTIONS.has(f) && !catalog.columnNames.has(f)) {
              reject(`Function not allowed (called as .${f}): ${f}`);
            }
          }
          break;
        }
        case "RangeTableSample":
        case "RangeTableFunc":
          reject("TABLESAMPLE and XMLTABLE are not allowed.");
      }
    });

    // Locations are UTF-8 byte offsets, not string indexes (matters for "Øst").
    const bytes = Buffer.from(sql, "utf8");
    const start = raw.stmt_location ?? 0;
    const end = raw.stmt_len ? start + raw.stmt_len : bytes.length;
    const statement = bytes.subarray(start, end).toString("utf8");
    return { ok: true, statement };
  } catch (e) {
    if (e instanceof Rejected) return { ok: false, reason: e.message };
    throw e;
  }
}

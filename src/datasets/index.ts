// What differs between the databases this server can sit in front of. The access rules are
// not here: they live in each database (03_security.sql, municipality/02_security.sql).
// Every database must provide app.my_employee_id(), null for an unknown login.

import { company } from "./company.js";
import { municipality } from "./municipality.js";

/** The row whoamiSql returns. Each dataset adds its own columns. */
export interface CurrentUser {
  username: string;
  today: string;
}

export interface Dataset {
  name: string;
  /** The only tables a query may touch. */
  tables: ReadonlySet<string>;
  /** The table with columns that only the approved role can read. */
  personalDataTable: string;
  /**
   * Fixed text, never built from the query. Found in the security review: a label derived from
   * the SQL could understate what it reads ("-- phone" in a comment, a whole row behind it),
   * and showing the SQL let control characters redraw the user's terminal. So the message
   * states the worst case, which is exactly what the approved role can read.
   */
  approvalMessage: string;
  whoamiSql: string;
  /** Plain-language version of the database's access rules, for the current user. */
  describeScope(me: CurrentUser): string;
  describeDefinitions(today: string): string;
}

const DATASETS: Record<string, Dataset> = { company, municipality };

/** From DATASET, default company. An unknown name stops the server. */
export function loadDataset(name = process.env["DATASET"] || "company"): Dataset {
  const dataset = Object.hasOwn(DATASETS, name) ? DATASETS[name] : undefined;
  if (!dataset) throw new Error(`Unknown DATASET: ${name}. Use one of: ${Object.keys(DATASETS).join(", ")}`);
  return dataset;
}

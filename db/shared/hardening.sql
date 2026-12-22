-- Run in every database this server connects to: these rights are per database.

-- Hardening --------------------------------------------------------------------------------

-- Block identity spoofing from inside a query: SELECT set_config('app.username', ...)
-- and set_config('role', ...) both fail with permission denied. The server sets identity
-- with SET LOCAL, which is a separate statement the agent cannot send (one statement per call).
revoke execute on function pg_catalog.set_config(text, text, boolean) from public;

-- All users share the mcp_reader role, and Postgres lets a role see and signal its own
-- other sessions. Without this, one user could read another user's live query text
-- (including the SET LOCAL identity) and cancel their queries.
revoke select on pg_catalog.pg_stat_activity from public;
revoke execute on function pg_catalog.pg_stat_get_activity(integer) from public;
revoke execute on function pg_catalog.pg_cancel_backend(integer) from public;
revoke execute on function pg_catalog.pg_terminate_backend(integer, bigint) from public;

-- Functions that must not be callable however a query is written. The validator's function
-- allowlist is not enough on its own: Postgres reads x.f as f(x) ("functional notation"),
-- so any one-argument function can be called without a function call in the SQL.
--   ts_stat, *_to_xml*: run an arbitrary SQL string, so no validator sees the inner query
--   pg_stat_get_*:      other sessions' live query text (all users share this role), statistics
--   pg_sleep*:          tie up a connection on purpose
--   relation sizes:     table totals across all teams
do $$
declare f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
    where p.pronamespace = 'pg_catalog'::regnamespace
      and (p.proname in ('ts_stat', 'pg_relation_size', 'pg_total_relation_size',
                         'pg_table_size', 'pg_indexes_size')
           or p.proname like 'pg_stat_get%'
           or p.proname like 'pg_sleep%'
           or p.proname like '%to_xml%')
  loop
    execute format('revoke execute on function %s from public', f);
  end loop;
end $$;

-- Accepted, documented residual: total row counts and value distributions of hidden rows
-- are visible through statistics views, pg_class.reltuples and planner estimates.
-- Aggregates only, never rows. The query validator (step 3) blocks system catalogs and EXPLAIN.

-- No temp tables for anyone but the owner.
do $$
begin
  execute format('revoke temporary on database %I from public', current_database());
end $$;

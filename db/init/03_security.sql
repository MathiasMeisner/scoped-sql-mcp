-- Access control. Enforced by Postgres, not by the application or the prompt.
--
-- Identity: before running the agent's query, the MCP server sets the
-- transaction-local setting app.username to the identity claim of the verified OIDC token.
-- It is matched to employees.login_id (the username in Keycloak, the object id in Entra ID).
-- All access below is derived from that single value.
-- Missing or unknown identity means no rows anywhere (fail closed).
--
-- Access matrix:
--                                   agent                     team_lead   finance
--   customers, subscriptions,      own team                  own team    all
--   invoices
--   cases                          assigned to me or         own team    none
--                                  unassigned, own team
--   teams, employees, products     all                       all         all

-- Identity helpers ----------------------------------------------------------------------
-- SECURITY DEFINER so they can read employees without being subject to its RLS.
-- Fixed search_path so a caller cannot hijack name resolution.

create schema app;
revoke all on schema app from public;

create function app.my_employee_id() returns int
language sql stable security definer
set search_path = pg_catalog, public
as $$ select id from public.employees where login_id = current_setting('app.username', true) $$;

create function app.my_role() returns text
language sql stable security definer
set search_path = pg_catalog, public
as $$ select role from public.employees where login_id = current_setting('app.username', true) $$;

create function app.my_team_id() returns int
language sql stable security definer
set search_path = pg_catalog, public
as $$ select team_id from public.employees where login_id = current_setting('app.username', true) $$;

-- Row-level security ---------------------------------------------------------------------
-- Helpers are wrapped in (select ...) so they are evaluated once per query, not per row.

alter table teams         enable row level security;
alter table employees     enable row level security;
alter table products      enable row level security;
alter table customers     enable row level security;
alter table subscriptions enable row level security;
alter table invoices      enable row level security;
alter table cases         enable row level security;

create policy staff_read on teams     for select using ((select app.my_employee_id()) is not null);
create policy staff_read on employees for select using ((select app.my_employee_id()) is not null);
create policy staff_read on products  for select using ((select app.my_employee_id()) is not null);

create policy customers_read on customers for select using (
  (select app.my_role()) = 'finance'
  or team_id = (select app.my_team_id())
);

-- Subscriptions and invoices follow customer visibility. The subquery on customers is
-- itself filtered by the customers policy, so there is one source of truth.
create policy subscriptions_read on subscriptions for select using (
  customer_id in (select id from customers)
);

create policy invoices_read on invoices for select using (
  customer_id in (select id from customers)
);

create policy cases_read on cases for select using (
  (select app.my_role()) in ('agent', 'team_lead')
  and customer_id in (select id from customers)
  and (
    (select app.my_role()) = 'team_lead'
    or assigned_to = (select app.my_employee_id())
    or assigned_to is null
  )
);

-- The role the MCP server connects as -----------------------------------------------------
-- Not owner, not superuser, no BYPASSRLS, SELECT only.
-- The grants are the real write barrier. Read-only transactions are defence in depth
-- (a statement can switch a transaction to read write; it still has no write grants).

create role mcp_reader login password 'dev-only-reader-password'
  nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
alter role mcp_reader set default_transaction_read_only = on;
alter role mcp_reader set statement_timeout = '5s';
-- Superuser-only setting, so the reader cannot raise it. Stops disk-filling sorts.
alter role mcp_reader set temp_file_limit = '100MB';

grant usage on schema app to mcp_reader;
grant select on teams, employees, products, customers, subscriptions, invoices, cases to mcp_reader;

revoke execute on all functions in schema app from public;
-- Must be global, not "in schema app": per-schema default privileges can only add to the
-- global defaults, and the global default gives PUBLIC execute on every new function.
alter default privileges revoke execute on functions from public;
grant execute on all functions in schema app to mcp_reader;

-- Personal data ------------------------------------------------------------------------------
-- The reader cannot select a customer's date of birth, phone, email or street. A query that
-- needs them runs as mcp_reader_pii, which the server switches to (SET LOCAL ROLE) only after
-- the user approved that one query. Enforced here, so a mistake in the validator or a prompt
-- cannot skip the approval. RLS policies apply to both roles alike.
-- Whole-row references (select *, to_jsonb(c), c::text) need every column, so they fail too.
-- Scope: customers' personal data. Staff names and work emails stay readable (colleagues are
-- part of the job), and free text in cases may still mention personal details.

revoke select on customers from mcp_reader;
grant select (id, customer_number, full_name, postal_code, city, segment, team_id, created_at)
  on customers to mcp_reader;

create role mcp_reader_pii nologin noinherit nobypassrls;
grant usage on schema app to mcp_reader_pii;
grant select on teams, employees, products, customers, subscriptions, invoices, cases to mcp_reader_pii;
grant execute on all functions in schema app to mcp_reader_pii;
-- SET without INHERIT: the reader has none of these rights until it switches role. The agent
-- cannot switch: SET is a separate statement, and set_config is revoked below.
grant mcp_reader_pii to mcp_reader with inherit false, set true;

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

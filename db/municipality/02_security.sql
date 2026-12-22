-- Access control for the municipality database. Same principle and same roles as
-- db/init/03_security.sql: Postgres enforces it, from the transaction-local app.username.
-- Missing or unknown identity means no rows anywhere (fail closed).
--
-- Access matrix:
--   cases, documents, parties      own department only (personnel cases belong to HR)
--   departments, caseworkers       all

create schema app;
revoke all on schema app from public;

-- The server asks every dataset for app.my_employee_id().
create function app.my_employee_id() returns int
language sql stable security definer
set search_path = pg_catalog, public
as $$ select id from public.caseworkers where login_id = current_setting('app.username', true) $$;

create function app.my_department_id() returns int
language sql stable security definer
set search_path = pg_catalog, public
as $$ select department_id from public.caseworkers where login_id = current_setting('app.username', true) $$;

alter table departments enable row level security;
alter table caseworkers enable row level security;
alter table cases       enable row level security;
alter table documents   enable row level security;
alter table parties     enable row level security;

create policy staff_read on departments for select using ((select app.my_employee_id()) is not null);
create policy staff_read on caseworkers for select using ((select app.my_employee_id()) is not null);

create policy cases_read on cases for select using (department_id = (select app.my_department_id()));

-- Documents and parties follow case visibility. The subquery on cases is itself filtered by
-- the cases policy, so there is one source of truth.
create policy documents_read on documents for select using (case_id in (select id from cases));
create policy parties_read   on parties   for select using (case_id in (select id from cases));

-- The roles exist already (they belong to the whole cluster). Rights are per database.
-- The parties' CPR number, address and email need the user's approval, so only the _pii role
-- reads them. Not covered: personal data inside documents.body. The reader needs the full text
-- to judge what can be released.
grant usage on schema app to mcp_reader, mcp_reader_pii;
grant select on departments, caseworkers, cases, documents to mcp_reader, mcp_reader_pii;
grant select (id, case_id, role, full_name) on parties to mcp_reader;
grant select on parties to mcp_reader_pii;

revoke execute on all functions in schema app from public;
alter default privileges revoke execute on functions from public;
grant execute on all functions in schema app to mcp_reader, mcp_reader_pii;

\i /db/shared/hardening.sql

SQL files here run once, in name order, when the Postgres volume is first created.
Re-create the database with `npm run db:reset`.

- `01_schema.sql` - tables, constraints and comments (the comments are what the agent sees)
- `02_seed.sql` - deterministic demo data for a fictional Danish subscription company
- `03_security.sql` - row-level security, the read-only `mcp_reader` role, and revoked functions
- `04_injection.sql` - prompt-injection test text planted in three existing cases (no new rows)
- `05_municipality.sql` - creates the second database from `db/municipality/`

`db/shared/hardening.sql` is run in both databases.

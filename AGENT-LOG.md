# Agent log

How this project was built with an AI coding agent (Claude Code). Short entries, written when something is worth telling. Mistakes and interventions matter more than successes.

Format: task · what the agent did and how it was verified · where the human stepped in and why · what changed afterwards.

---

## 2026-11-25 · Architecture: where does the LLM live?

- **Agent:** Proposed keeping the LLM in the client. The server exposes schema and query tools and never writes SQL itself. Reason: security then does not depend on model behaviour, and the server can be tested without AI.
- **Human:** Accepted. Also accepted dropping a custom chat UI (Claude Code and a small CLI agent are enough) and choosing Node over Bun.
- **Changed:** Written into CLAUDE.md as an architecture rule.

## 2026-11-26 · Step 0: skeleton

- **Agent:** Created the TS project, Docker Compose with Postgres 17, `.env.example`, README stub and CLAUDE.md. Verified with `npm install` and `tsc --noEmit` (clean). Chose the simple path on purpose: no test framework, linter or MCP SDK yet, because nothing needs them before step 1-3.
- **Verification gap, then closed:** The first `docker compose up` failed because the local Docker engine was not ready. The agent stopped and reported it as unverified instead of calling the step done. After Docker was restarted: container healthy, `select version()` returned PostgreSQL 17.12.
- **Human:** Changed the working rule. The agent may now run git itself, but commits carry no co-author trailer, and push still needs approval.
- **Changed:** CLAUDE.md is the persistent context for agents from the first commit (architecture, security and working rules). Git rule updated there.

## 2026-11-26 · Step 1: schema and demo data

- **Agent:** Designed a fictional Danish subscription company (3 teams, 18 employees, 2,000 customers, about 4,000 subscriptions, 20,000 invoices, 3,000 cases). Chose the shape for what RLS must cut along later: own team, team lead, finance. Table and column comments are written for the agent, since `describe_schema` will expose them. Seeding is plain SQL with a fixed random seed, no faker dependency.
- **Verified:** Sanity queries for row counts, team split, case status dates, overdue rate, no cases assigned across teams, no cases before the customer existed, nothing dated after the as-of date. Determinism: reset twice, identical md5 fingerprint over all generated rows.
- **Bug found by verification:** The first sanity run failed with "database system is shutting down". The Compose healthcheck reported healthy while Postgres was still running init scripts on its temporary socket-only server. Fixed by checking over TCP. Without the check, later steps would have had flaky starts.
- **Changed:** Added `.gitattributes` (LF) because Windows `autocrlf` would break shell scripts mounted into Linux containers.

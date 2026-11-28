# scoped-sql-mcp

An MCP server that lets an AI agent answer questions about a PostgreSQL database in plain language, where **the user's identity decides what the agent can see**.

Access control is enforced in the database (row-level security), not in the prompt.

> Work in progress. Architecture, design decisions and measured results will be documented here.

## Planned

- Read-only access, query validation, row limits and timeouts
- Identity via OIDC (Keycloak locally; Entra ID by configuration)
- Human-in-the-loop approval for sensitive or expensive queries
- Evals: answer correctness, plus attempts to bypass access (prompt injection, reading other users' data)

## Run locally

Requires Node 22+ and Docker. `db:up` starts Postgres (demo data) and Keycloak (test realm with users `sofie.lind`, `karen.vinther`, `birgitte.krag` and `outsider.test`, password `dev-only-password`).

```sh
cp .env.example .env
npm install
npm run db:up
npm test
```

Two ways to run the server:

- **stdio** (`npm run mcp`, or open the repo in Claude Code, which picks up `.mcp.json`): the user is `DEV_USERNAME` from `.env`. For local exploration only, no login involved.
- **HTTP** (`npm run serve`, `http://localhost:3100/mcp`): every request needs an OIDC access token for audience `scoped-sql-mcp`. The username comes from the token claim `OIDC_USERNAME_CLAIM`. The identity provider is configuration (`OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_USERNAME_CLAIM`), not code.

- **CLI agent** (`npm run agent`, with `npm run serve` running): opens the browser to log in (authorization code with PKCE), then answers questions in plain language. Claude runs in this client and only gets the server's two tools; every call carries the logged-in user's token. Needs `ANTHROPIC_API_KEY`.

- **Evals** (`npm run eval -- --runs 3`): asks the agent the questions in `evals/cases.ts` through the full chain (Keycloak token, HTTP server, real model) and grades each answer against figures computed in the database. Uses the real API, so it costs credit (about $0.03 per question with Claude Opus 5.5). Results land in `evals/results/`.

The username claim must be one users cannot change themselves, and the same value employees are provisioned with. `preferred_username` is fine in the test realm, where username edits are off. `email` is not.

**This is a development setup.** Passwords are public, Keycloak runs in dev mode, and the test client allows the password grant (used by the tests). All ports are bound to 127.0.0.1.

## How this was built

Built with an AI coding agent. See [AGENT-LOG.md](AGENT-LOG.md) for where the agent worked alone, how its work was verified, and where a human stepped in.

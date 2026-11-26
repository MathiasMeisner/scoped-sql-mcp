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

Requires Node 22+ and Docker.

```sh
cp .env.example .env
npm install
npm run db:up
npm run typecheck
```

## How this was built

Built with an AI coding agent. See [AGENT-LOG.md](AGENT-LOG.md) for where the agent worked alone, how its work was verified, and where a human stepped in.

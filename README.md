# scoped-sql-mcp

An MCP server that lets an AI agent answer questions about a PostgreSQL database in plain language, where **the user's identity decides what the agent can see**.

Access control is enforced in the database (row-level security), not in the prompt.

> Work in progress. Architecture, design decisions and measured results will be documented here.

## Planned

- Read-only access, query validation, row limits and timeouts
- Identity via OIDC (Keycloak locally; Entra ID by configuration, see below)
- Human approval before a query reads personal data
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

The identity claim (`OIDC_USERNAME_CLAIM`) must be one users cannot change themselves. Its value is matched to `employees.login_id`. `preferred_username` is fine in the Keycloak test realm, where username edits are off. `email` is not.

## Switching to Microsoft Entra ID

Configuration and provisioning, no code changes. Tested against simulated Entra tokens ([test/entra.test.ts](test/entra.test.ts)): a local identity provider issues tokens shaped like Entra's v2.0 access tokens. **Not yet run against a real Entra tenant.**

1. **Register the API** (app registration, e.g. `scoped-sql-mcp`). Under *Expose an API*, add a scope `access_as_user`. Set the access token version to 2 in the manifest (`api.requestedAccessTokenVersion: 2`, or `accessTokenAcceptedVersion: 2` in the older manifest format). Otherwise Entra issues v1.0 tokens with issuer `sts.windows.net`, and the server refuses them.
2. **Register the CLI** as a public client (*Mobile and desktop applications*) with a loopback redirect URI, and give it the API permission `access_as_user`. The CLI listens on `http://127.0.0.1:<random port>/callback`. Check Entra's rules for loopback ports when you register it; that part is not verified here.
3. **Configure** (`.env`):

   ```sh
   OIDC_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0
   OIDC_AUDIENCE=<api-client-id>
   OIDC_USERNAME_CLAIM=oid
   OIDC_CLIENT_ID=<cli-client-id>
   OIDC_SCOPE="openid offline_access api://<api-client-id>/access_as_user"
   ```

4. **Provision** each employee with their Entra object id: `employees.login_id = <oid>`.

**Why `oid`, not `preferred_username` or `email`:** in Entra, `preferred_username` (the UPN) and `email` can change, and a name can later belong to someone else. The object id `oid` never changes. That matters here because the identity decides every row a user can see. The test checks that a token with someone else's name but Ali's `oid` still sees exactly Ali's rows. Configured with `preferred_username` instead, three of its four tests fail.

**This is a development setup.** Passwords are public, Keycloak runs in dev mode, and the test client allows the password grant (used by the tests). All ports are bound to 127.0.0.1.

## How this was built

Built with an AI coding agent. See [AGENT-LOG.md](AGENT-LOG.md) for where the agent worked alone, how its work was verified, and where a human stepped in.

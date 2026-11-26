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

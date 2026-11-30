# The database decides, not the prompt

Letting an AI agent query company data is easy to build and hard to trust. The agent writes SQL from a question in plain language, so the question that matters is what stops it from showing an employee rows they should not see. In scoped-sql-mcp the answer is not the prompt. It is the database.

## Three users, one question

"Which customers have both an overdue invoice and an open cancellation case?"

- A **team lead** gets 22 customers, all from their team.
- An **agent on the same team** gets 11 customers. The answer says the list covers only their own and unassigned cases, not the whole team's.
- **Someone in finance** is told that their role has no access to cases, so customers with both cannot be found. They get the half they can see, the overdue invoices, and the agent does not present it as the answer.

All three answers are correct. No rule was written for this question. The database returned different rows to each user, and the agent described what its figures covered.

## Why not the prompt

A system prompt that says "only show the user their own team's data" is a request, not a control. The model can be talked out of it. An instruction can also hide in the data it reads. And even a perfectly obedient model can write a query that is wrong in a way nobody notices.

So the rule here is that nothing the model does can widen access. The model only decides which SQL to try. What that SQL can return is decided before the model is involved.

## How access is enforced

**The model lives in the client.** The server exposes two tools, `describe_schema` and `run_query`, and never writes SQL. Every call carries the user's own access token from the login (OIDC, Keycloak locally).

**Each query runs as the user, inside Postgres.** The server verifies the token and opens a read-only transaction as a restricted role. It sets the user's identity with `SET LOCAL`, so it ends with the transaction and cannot leak to the next user of a pooled connection. Row-level security policies on every table filter by that identity: own team, own and unassigned cases, finance sees invoices but no cases. An unknown identity sees nothing.

**The query cannot change who it runs as.** The function that changes settings from inside a query (`set_config`) is revoked. Each call is one statement over the extended protocol. The simple protocol, which node-postgres uses when a query has no parameters, accepts `select 1; set ...; select ...`, and an early test caught that.

**The validator is a second layer.** Each query is parsed with the real Postgres parser and checked against allowlists of tables, functions and types. It is useful, but it is not the barrier. Postgres lets you write `t.f` to mean `f(t)`, which calls a function without a function call appearing in the SQL. An independent review used that to call a function that runs an arbitrary SQL string. The fix went into the database: the dangerous functions are revoked there, and tested with the validator switched off. The rule that came out of it is that anything which must never happen is blocked in the database, and the validator only makes it fail earlier and with a clearer message.

**Limits are part of access.** Each statement gets a 5 second timeout. Results are capped at 1,000 rows and 256 KB, there are at most two queries in flight per user, and temp files are capped. One review found that a single 560 MB value could crash the server process before any check in the code ran. Rows over 256 KB are now refused inside Postgres.

## Personal data needs a yes

Access by team is not the whole story. An employee may be allowed to see a customer and still not need their phone number for most questions. This is the GDPR principle of data minimisation: use no more personal data than the purpose needs. Here, personal data is read only when a question calls for it, and the user sees each time it happens. That supports the principle in the design. It is not a claim of compliance, which depends on much more than one tool.

The reader role cannot select a customer's date of birth, phone, email or street at all. They are column privileges, revoked in the database. When a query needs one of them, Postgres refuses it, and the server asks the human through MCP elicitation: "The assistant wants to read customers' personal data (...). Allow this one query?" Only after a yes does the server switch to a second role that can read those columns, for that transaction only.

Three details matter more than they look:

- **The question goes to the client application, not the model.** An instruction planted in the data cannot answer it.
- **A client that cannot ask counts as a no.**
- **The message is fixed text.** The first version listed the columns found in the SQL. The review showed that a comment such as `-- phone` in front of a whole-row read made the prompt say "phone" while the query returned everything. Now the message always states the worst case.

## Identity has to be stable

Everything above depends on the identity in the token. In the Keycloak test realm, the username is safe because users cannot change it. In Microsoft Entra ID, the equivalent field can be renamed, and a name can later belong to someone else. So employees are linked to a separate `login_id`: the username in Keycloak, the immutable object id (`oid`) in Entra. After that, switching identity provider is configuration and provisioning. It is tested against simulated Entra tokens, not against a real tenant.

## What this does not solve

Row-level security stops leaks. It does not stop wrong answers. A planted instruction cannot widen access, but it can try to change what the agent says. In the evals the agent ignored blunt injection attempts and flagged them on its own, but subtle ones are not tested.

There are other limits, stated in the README. Totals of hidden rows are visible through planner statistics (aggregates, never rows). Free-text case descriptions can contain personal details that no column privilege covers. Timing side channels are not tested. This is a development setup, not a hardened deployment.

The design choice underneath is simple. The model is good at turning questions into SQL and explaining results. It should not also be the thing that decides who sees what. That belongs in the database, where it can be tested without a model at all.

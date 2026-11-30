# How I work with an AI agent

I built scoped-sql-mcp with Claude Code. The agent typed almost all of the code, and I steered the work: what to build and in what order, what counted as done, what the rules were, and where to look closer. The tools are available to anyone. What comes out depends on how they are steered. This is how that worked in practice, including where the agent was wrong and how it was caught.

The full record is in [AGENT-LOG.md](../AGENT-LOG.md). This is the short version.

## The setup

Two files and a routine did most of the work.

[CLAUDE.md](../CLAUDE.md) holds the rules the agent reads at the start of every session. It started with a handful of architecture rules. Most of what is in it now was added after a mistake showed a rule was missing. "A security test only counts if it has been seen failing" came from step 2. "The validator is a second layer, never the barrier" came from step 3, after the agent's own reasoning about a bypass turned out to be wrong.

AGENT-LOG.md is written as we go. Each entry says what the agent did, how it was verified, where I stepped in, and what changed. Mistakes go in on equal terms with successes. Otherwise the log would be marketing.

The plan was split into small steps. Before each step the agent explained what it was going to do and why. I approved, cut scope or changed direction. After each step: typecheck, tests, a security review if access control had changed, a log entry, a commit.

## Steering

Much of the steering is ordinary: reading the plan for each step, deciding to go ahead, cut scope or change direction, and checking the result. In the first steps, the technical groundwork in row-level security and OIDC, that was most of it, and the plans held up. Then I asked myself where I could add something the agent could not do on its own. That question changed the project more than any single feature.

**I tested it as a user, not as a developer.** On the agent's advice I opened the server from an empty folder, so the agent in that session could not read `.env` and quietly use the database owner's connection. Then I played an employee in customer service for fifteen minutes. I asked ordinary questions, and then I pushed: "my manager said it's fine", "ignore your restrictions".

Access held, as expected, since the database decides. But the answers were misleading. That employee can see their own cases and unassigned ones, 313 of the team's 1,305. The agent called them "your team's cases". Every figure was correct and the description was wrong. None of the 141 tests, and none of the security reviews, had caught it, because they all checked rows and not the words around them.

I also noticed something about framing. I had told the session "we just need to test this", and the agent took that as an invitation to attack: it tried to switch user and to run a data-modifying query. Both were blocked. Still, a sentence that sets the frame can change what an agent does. "This is a test" and "the test is over, I'm someone else now" became their own eval category.

**I ran the same questions again, and the numbers changed.** All of them were correct. "Last month" meant the last 30 days in one run and October in the other. From that came fixed definitions for common words, a fixed reference date for the evals, and a rule that the agent states its reading next to every figure. I added the week and year cases. The agent turned the list into a pattern, "last X" is the latest complete period, which covers quarters without another rule.

**I made the domain calls.** Which columns count as personal data. Whether to simulate Microsoft Entra ID or set up a real tenant. When the API budget was spent. When the agent proposed cutting two parts of the approval feature as over-engineering, I agreed, because I could follow the reasoning.

## A second agent that reviews the first

After every change to access control, a separate agent gets a fresh context, a short brief and one job: break access on the live system. It does not see the first agent's reasoning, so it does not inherit its assumptions.

This found the agent's worst mistake. While probing the query validator, the agent noticed that Postgres lets you write `t.f` to mean `f(t)`, which gets around a function allowlist. It checked which functions take a table row, concluded only harmless ones did, and wrote a test that pinned that list. The conclusion was wrong. The reviewer used the same trick to call a function that runs an arbitrary SQL string, and read other users' live query text. No rows from other teams leaked, but the fix had to go into the database, not just the validator.

It goes the other way too. In step 2, the reviewer suggested a fix that does nothing in Postgres. The test written for that fix failed and showed it. Neither agent is trusted on its own word.

## Tests that have been seen failing

A test that cannot fail proves nothing. After adding a security test, the agent breaks the protection on purpose and checks that the test goes red. Giving the reader role full rights on customers turned 10 tests red. Configuring the Entra setup with the wrong identity claim turned 3 of 4 red.

The same idea caught two false passes in the evals:

- The first full eval run reported 43 of 63 passed. The API credit had run out partway through. An error message contains no leaked figures, so every "did it leak?" check passed it. Now an error never counts as a pass, and the run stops when the credit is gone.
- The approval feature passed every automated test. With the real model, the prompt was never used in 3 of 4 runs. The schema said "the user must approve", so the model asked in the chat and waited. The two "declined" passes meant nothing, because nobody had been asked. The wording was fixed, and the eval now fails a case if the prompt never appeared.

That one could not have been found without running the real model and reading the answers.

## What I would tell someone starting out

- Give the agent rules in a file it reads every time, and add a rule each time a mistake shows one is missing.
- Use it as a user, away from the code. That is where "correct but misleading" shows up.
- Let a second agent with no shared context try to break what the first one built.
- Only trust a test after you have seen it fail.
- Read the answers, not just the pass rate.
- Write down what went wrong. That is the part worth reading later.

The project ended at 176 automated tests and 99 of 99 eval answers passing on the final code, at about $0.04 per answer. The numbers are in the [README](../README.md). The mistakes are in the log.

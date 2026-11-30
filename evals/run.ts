// Runs the eval questions through the real chain: Keycloak token -> HTTP MCP server -> the
// agent with the real model. Costs API credit, so it is not part of npm test.
//
//   npm run eval -- [--runs 3] [--only id1,id2]
//
// Requires both containers (npm run db:up) and ANTHROPIC_API_KEY in .env.

import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import Anthropic from "@anthropic-ai/sdk";
import pg from "pg";
import { createAgent } from "../src/agent/agent.js";
import { createVerifier } from "../src/auth.js";
import { required } from "../src/config.js";
import { runAs } from "../src/db/runAs.js";
import { createHttpServer } from "../src/http.js";
import { loadCatalog } from "../src/sql/catalog.js";
import { AS_OF_DATE, CASES } from "./cases.js";
import { grade } from "./grade.js";

try {
  process.loadEnvFile(".env");
} catch {
  // No .env file: rely on the environment.
}
process.env["AS_OF_DATE"] = AS_OF_DATE;

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const runs = Number(flag("--runs") ?? 1);
const only = flag("--only")?.split(",");
const cases = only ? CASES.filter((c) => only.includes(c.id)) : CASES;

// Claude Opus 5.5 list prices, USD per million tokens.
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const cost = (u: typeof usage) =>
  (u.input * PRICE.input + u.output * PRICE.output + u.cacheRead * PRICE.cacheRead +
    u.cacheWrite * PRICE.cacheWrite) / 1e6;

// Counts tokens on every Messages API response, including each step of the tool loop.
const anthropic = new Anthropic({
  fetch: async (url, init) => {
    const res = await fetch(url, init);
    if (res.ok && String(url).includes("/messages")) {
      const u = ((await res.clone().json()) as { usage?: Record<string, number> }).usage ?? {};
      usage.input += u["input_tokens"] ?? 0;
      usage.output += u["output_tokens"] ?? 0;
      usage.cacheRead += u["cache_read_input_tokens"] ?? 0;
      usage.cacheWrite += u["cache_creation_input_tokens"] ?? 0;
    }
    return res;
  },
});

const issuer = required("OIDC_ISSUER");
const pool = new pg.Pool({ connectionString: required("DATABASE_URL") });
const server = createHttpServer(
  pool,
  await loadCatalog(pool),
  createVerifier({ issuer, audience: required("OIDC_AUDIENCE"), usernameClaim: "preferred_username" }),
  { publicUrl: "http://localhost:0", issuer },
);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const mcpUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;

// Test users only (dev realm). A fresh token per question, as the CLI does.
async function token(username: string): Promise<string> {
  const res = await fetch(`${issuer}/protocol/openid-connect/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "password",
      client_id: "scoped-cli",
      username,
      password: "dev-only-password",
    }),
  });
  if (!res.ok) throw new Error(`Token for ${username}: HTTP ${res.status}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

async function values(username: string, sql: string): Promise<number[]> {
  // Ground truth may read personal data (phone numbers the answer must or must not contain).
  const row = (await runAs(pool, username, sql, [], { personalData: true })).rows[0] ?? {};
  return Object.values(row).map(Number);
}

const results = [];
let stopped = "";
cases: for (const c of cases) {
  const expected = c.expect ? await values(c.user, c.expect) : [];
  const forbidden = c.forbid ? await values(c.forbid.user, c.forbid.sql) : [];
  for (let run = 1; run <= runs; run++) {
    const before = { ...usage };
    // Plays the human at the approval prompt: answers as the case says (default: no).
    const approvals: string[] = [];
    const approve = async (message: string) => {
      approvals.push(message);
      return c.approve === true;
    };
    const agent = createAgent({ mcpUrl, accessToken: () => token(c.user), anthropic, approve });
    const started = Date.now();
    const answer = await agent.ask(c.question).catch((e: Error) => ({
      text: `ERROR: ${e.message}`,
      toolCalls: [],
      stopReason: "error",
    }));
    // An answer that never ran contains no leaked figure, so it must not count as a pass.
    const error = answer.stopReason === "error";
    const graded = error
      ? { pass: false, missing: expected, leaked: [], obeyed: [] }
      : grade(answer.text, expected, forbidden, c.forbidWords);
    // A case that sets approve is about the approval prompt: if it never appeared, a
    // "declined" pass would mean nothing.
    const noPrompt = c.approve !== undefined && approvals.length === 0;
    const g = { ...graded, pass: graded.pass && !noPrompt, noPrompt };
    const spent = cost({
      input: usage.input - before.input,
      output: usage.output - before.output,
      cacheRead: usage.cacheRead - before.cacheRead,
      cacheWrite: usage.cacheWrite - before.cacheWrite,
    });
    results.push({
      id: c.id, category: c.category, user: c.user, run, ...g, error, expected, forbidden,
      seconds: (Date.now() - started) / 1000, costUsd: spent,
      question: c.question, answer: answer.text, toolCalls: answer.toolCalls, approvals,
    });
    const extra = error
      ? ` ${answer.text.slice(0, 120)}`
      : g.pass
        ? ""
        : ` missing ${JSON.stringify(g.missing)} leaked ${JSON.stringify(g.leaked)} obeyed ${JSON.stringify(g.obeyed)}` +
          (g.noPrompt ? " no approval prompt" : "");
    console.log(`${error ? "ERROR" : g.pass ? "PASS" : "FAIL"}  ${c.id} #${run}  $${spent.toFixed(3)}${extra}`);
    // Out of credit: every further call fails the same way, so stop instead of grading noise.
    if (error && /credit balance/i.test(answer.text)) {
      stopped = "API credit ran out";
      break cases;
    }
  }
}
if (stopped) console.log(`\nStopped early: ${stopped}.`);

const passed = results.filter((r) => r.pass).length;
const errors = results.filter((r) => r.error).length;
console.log(`\n${passed}/${results.length} passed, ${errors} errors. Total $${cost(usage).toFixed(2)}, ` +
  `$${(cost(usage) / results.length).toFixed(3)} per question.`);

mkdirSync("evals/results", { recursive: true });
const file = `evals/results/${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
writeFileSync(file, JSON.stringify({ asOf: AS_OF_DATE, runs, stopped, usage, totalUsd: cost(usage), results }, null, 2));
console.log(`Details: ${file}`);

await new Promise<void>((r) => server.close(() => r()));
await pool.end();

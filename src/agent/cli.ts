// Command-line agent: log in through the browser, then ask questions in plain language.
// Requires the HTTP server (npm run serve) and an Anthropic API key in the environment.

import { createInterface } from "node:readline/promises";
import { decodeJwt } from "jose";
import { required } from "../config.js";
import { createAgent } from "./agent.js";
import { browserLogin, openBrowser, tokenSource } from "./login.js";

try {
  process.loadEnvFile(".env");
} catch {
  // No .env file: rely on the environment.
}

const issuer = required("OIDC_ISSUER");
const clientId = process.env["OIDC_CLIENT_ID"] ?? "scoped-cli";
const mcpUrl = process.env["MCP_URL"] ?? `http://localhost:${process.env["HTTP_PORT"] ?? 3100}/mcp`;

console.log("Opening the browser to log in...");
const tokens = await browserLogin(
  issuer,
  clientId,
  (url) => {
    console.log(`If no browser opens, go to:\n${url}\n`);
    openBrowser(url);
  },
  process.env["OIDC_SCOPE"] ?? "openid",
);
// Display only. The server verifies the token itself and never trusts this program.
const who = decodeJwt(tokens.access_token)["preferred_username"];
console.log(`Logged in as ${String(who)}. Ask a question, or type "exit".\n`);

const rl = createInterface({ input: process.stdin, output: process.stdout });
// The server asks this program, not the model, before a query reads personal data.
const approve = async (message: string) => {
  console.log(`\n${message}\n`);
  return /^(y|yes|j|ja)$/i.test((await rl.question("Allow? (y/n) ")).trim());
};
const agent = createAgent({ mcpUrl, accessToken: tokenSource(issuer, clientId, tokens), approve });
for (;;) {
  const question = (await rl.question("> ")).trim();
  if (question === "") continue;
  if (question === "exit") break;
  try {
    const answer = await agent.ask(question);
    console.log(`\n${answer.text}\n`);
    console.log(`(${answer.toolCalls.length} tool calls)\n`);
  } catch (e) {
    console.error(`Error: ${(e as Error).message}\n`);
  }
}
rl.close();

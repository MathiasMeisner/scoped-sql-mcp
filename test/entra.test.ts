// Switching to Microsoft Entra ID is configuration: the same server, verifier and database,
// with Entra's issuer, audience and identity claim. Entra is simulated here by a local
// identity provider that issues tokens shaped like Entra's v2.0 access tokens (issuer path,
// GUID audience, oid, tid, scp, a UPN in preferred_username). Not run against a real tenant.
// Requires Postgres: npm run db:up

import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifier } from "../src/auth.js";
import { createHttpServer } from "../src/http.js";
import { loadCatalog } from "../src/sql/catalog.js";

const TENANT = "9f3c2a1e-4b5d-4c6e-8f70-1a2b3c4d5e6f";
const API_CLIENT_ID = "5b1d7c2e-8a9f-4e3d-b2c1-0f9e8d7c6b5a";
// Entra object id for Ali Hassan (agent, Kundeservice Øst). Set as his login_id below.
const ALI_OID = "3e8a6f1d-2c4b-4a7e-9d5f-6b1c0a2e4d8f";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const owner = new pg.Pool({ connectionString: process.env.OWNER_DATABASE_URL });
let idp: Server;
let mcp: ReturnType<typeof createHttpServer>;
let issuer: string;
let mcpUrl: string;
let key: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  key = pair.privateKey;
  const jwks = JSON.stringify({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" }] });
  idp = createServer((req, res) => {
    if (req.url === `/${TENANT}/v2.0/.well-known/openid-configuration`) {
      res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/discovery/keys` }));
    } else if (req.url === `/${TENANT}/v2.0/discovery/keys`) {
      res.end(jwks);
    } else res.writeHead(404).end();
  });
  await new Promise<void>((r) => idp.listen(0, "127.0.0.1", r));
  // Entra's v2.0 issuer: https://login.microsoftonline.com/<tenant id>/v2.0
  issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}/${TENANT}/v2.0`;

  // Provisioning, not code: the employee is linked to the Entra object id.
  await owner.query("update employees set login_id = $1 where username = 'ali.hassan'", [ALI_OID]);

  // The configuration that differs from Keycloak: issuer, audience, claim.
  mcp = createHttpServer(
    pool,
    await loadCatalog(pool),
    createVerifier({ issuer, audience: API_CLIENT_ID, usernameClaim: "oid" }),
    { publicUrl: "http://localhost:0", issuer },
  );
  await new Promise<void>((r) => mcp.listen(0, "127.0.0.1", r));
  mcpUrl = `http://127.0.0.1:${(mcp.address() as AddressInfo).port}/mcp`;
});

afterAll(async () => {
  await owner.query("update employees set login_id = username where username = 'ali.hassan'");
  await new Promise<void>((r) => mcp.close(() => r()));
  await new Promise<void>((r) => idp.close(() => r()));
  await pool.end();
  await owner.end();
});

/** An access token as Entra issues it for an API with accessTokenAcceptedVersion 2. */
function entraToken(claims: Record<string, unknown> = {}, iss = issuer) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    oid: ALI_OID,
    tid: TENANT,
    preferred_username: "ali.hassan@contoso.onmicrosoft.com",
    name: "Ali Hassan",
    scp: "access_as_user",
    ver: "2.0",
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid: "k1", typ: "JWT" })
    .setIssuer(iss)
    .setAudience(API_CLIENT_ID)
    .setIssuedAt(now)
    .setNotBefore(now)
    .setExpirationTime(now + 3600)
    .sign(key);
}

async function countCases(token: string): Promise<number> {
  const client = new Client({ name: "test", version: "0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  try {
    const r = await client.callTool({ name: "run_query", arguments: { sql: "select count(*) from cases" } });
    return Number(JSON.parse((r.content as { text: string }[])[0]!.text).rows[0][0]);
  } finally {
    await transport.terminateSession().catch(() => {});
    await client.close();
  }
}

describe("Entra ID by configuration", () => {
  it("an Entra token reaches the database as the linked employee", async () => {
    const expected = await owner.query<{ n: string }>(
      `select count(*) as n from cases k join customers c on c.id = k.customer_id
       join teams t on t.id = c.team_id
       where t.name = 'Kundeservice Øst'
         and (k.assigned_to is null or k.assigned_to = (select id from employees where username = 'ali.hassan'))`,
    );
    expect(await countCases(await entraToken())).toBe(Number(expected.rows[0]!.n));
  });

  // The reason for oid: a user's UPN (preferred_username) can be renamed, and a name can be
  // reused by a later employee. The object id never changes.
  it("identity follows oid, not the name in the token", async () => {
    const asAli = await countCases(await entraToken());
    const renamed = await countCases(await entraToken({ preferred_username: "karen.vinther@contoso.onmicrosoft.com" }));
    expect(renamed).toBe(asAli);
  });

  it("a valid user who is not provisioned sees nothing", async () => {
    expect(await countCases(await entraToken({ oid: "00000000-1111-2222-3333-444444444444" }))).toBe(0);
  });

  // Entra issues v1.0 tokens (issuer sts.windows.net) unless the API asks for v2.0.
  it("refuses a token with another issuer, such as Entra's v1.0 endpoint", async () => {
    const v1 = await entraToken({}, `https://sts.windows.net/${TENANT}/`);
    const res = await fetch(mcpUrl, { method: "POST", headers: { Authorization: `Bearer ${v1}` }, body: "{}" });
    expect(res.status).toBe(401);
  });
});

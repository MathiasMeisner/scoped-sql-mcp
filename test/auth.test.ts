// Token verification against a fake identity provider, so each test token can be valid in
// every way except one. That proves each check on its own. No database or Keycloak needed.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthError, createVerifier, type TokenVerifier } from "../src/auth.js";

let idp: Server;
let issuer: string;
let verifier: TokenVerifier;
let key: CryptoKey;
let otherKey: CryptoKey;
let jwks = "";
const AUD = "scoped-sql-mcp";

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  key = pair.privateKey;
  ({ privateKey: otherKey } = await generateKeyPair("RS256"));
  const publicJwk = await exportJWK(pair.publicKey);
  jwks = JSON.stringify({ keys: [{ ...publicJwk, kid: "k1", alg: "RS256", use: "sig" }] });
  idp = createServer((req, res) => {
    if (req.url === "/.well-known/openid-configuration") {
      res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/jwks` }));
    } else if (req.url === "/jwks") {
      res.end(jwks);
    } else res.writeHead(404).end();
  });
  await new Promise<void>((r) => idp.listen(0, "127.0.0.1", r));
  issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
  verifier = createVerifier({ issuer, audience: AUD, usernameClaim: "preferred_username" });
});
afterAll(() => new Promise<void>((r) => idp.close(() => r())));

function token(claims: JWTPayload = {}, opts: { alg?: string; signWith?: CryptoKey | Uint8Array } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ preferred_username: "sofie.lind", ...claims })
    .setProtectedHeader({ alg: opts.alg ?? "RS256", kid: "k1" })
    .setIssuer((claims.iss as string) ?? issuer)
    .setAudience((claims.aud as string) ?? AUD)
    .setIssuedAt((claims.iat as number) ?? now)
    .setExpirationTime((claims.exp as number) ?? now + 300)
    .sign(opts.signWith ?? key);
}

async function rejects(t: string, reason: RegExp) {
  await expect(verifier.verify(t)).rejects.toThrow(AuthError);
  await expect(verifier.verify(t)).rejects.toThrow(reason);
}

describe("token verification", () => {
  it("accepts a valid token and returns the username claim", async () => {
    expect(await verifier.verify(await token())).toBe("sofie.lind");
  });

  it("rejects a token signed by another key", async () => {
    await rejects(await token({}, { signWith: otherKey }), /SIGNATURE/);
  });

  it("rejects a token whose payload was changed after signing", async () => {
    const [h, , s] = (await token()).split(".");
    const forged = Buffer.from(JSON.stringify({
      preferred_username: "karen.vinther", iss: issuer, aud: AUD,
      iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300,
    })).toString("base64url");
    await rejects(`${h}.${forged}.${s}`, /SIGNATURE/);
  });

  it("rejects an expired token", async () => {
    const now = Math.floor(Date.now() / 1000);
    await rejects(await token({ iat: now - 600, exp: now - 120 }), /EXPIRED/);
  });

  it("rejects a token for another audience", async () => {
    await rejects(await token({ aud: "some-other-app" }), /CLAIM_VALIDATION/);
  });

  it("rejects a token from another issuer", async () => {
    await rejects(await token({ iss: "http://evil.example" }), /CLAIM_VALIDATION/);
  });

  it("rejects an unsigned token (alg none)", async () => {
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const none = `${enc({ alg: "none" })}.${enc({ preferred_username: "karen.vinther", iss: issuer, aud: AUD, iat: now, exp: now + 300 })}.`;
    await rejects(none, /Invalid token/);
  });

  it("rejects an HMAC token (algorithm confusion)", async () => {
    await rejects(await token({}, { alg: "HS256", signWith: new TextEncoder().encode("x".repeat(32)) }), /ALG_NOT_ALLOWED/);
  });

  it("rejects a token without the username claim", async () => {
    await rejects(await token({ preferred_username: undefined }), /no "preferred_username" claim/);
  });

  it("rejects garbage", async () => {
    await rejects("not.a.jwt", /Invalid token/);
  });
});

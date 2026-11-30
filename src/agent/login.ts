import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { decodeJwt } from "jose";

// Browser login for a command-line app: OAuth authorization code flow with PKCE and a
// loopback redirect (RFC 8252). No client secret, no password typed into this program.
// Works the same against Keycloak or Entra ID; only the issuer and client id change.

export interface Tokens {
  access_token: string;
  refresh_token?: string;
}

interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string;
}

async function discover(issuer: string): Promise<Discovery> {
  const res = await fetch(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`OIDC discovery failed: HTTP ${res.status}`);
  return (await res.json()) as Discovery;
}

const base64url = (b: Buffer) => b.toString("base64url");

/** Opens the system browser without a shell, so characters like & in the URL are safe. */
export function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
}

export async function browserLogin(
  issuer: string,
  clientId: string,
  open: (url: string) => void | Promise<void> = openBrowser,
  // Keycloak adds the API audience with a mapper. Entra ID needs the API's scope here,
  // e.g. "openid offline_access api://<api-client-id>/access_as_user".
  scope = "openid",
): Promise<Tokens> {
  const { authorization_endpoint, token_endpoint } = await discover(issuer);
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const state = base64url(randomBytes(16));

  // Wait for the browser to come back to http://127.0.0.1:<random port>/callback.
  let resolveCode!: (code: string) => void;
  let rejectCode!: (e: Error) => void;
  const codePromise = new Promise<string>((res, rej) => {
    resolveCode = res;
    rejectCode = rej;
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") return void res.writeHead(404).end();
    const code = url.searchParams.get("code");
    const ok = code && url.searchParams.get("state") === state;
    res.writeHead(ok ? 200 : 400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(ok ? "Logged in. You can close this tab." : "Login failed.");
    if (ok) resolveCode(code);
    else rejectCode(new Error(url.searchParams.get("error_description") ?? "Login failed (state mismatch)"));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;

  try {
    const authUrl = new URL(authorization_endpoint);
    authUrl.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();
    await open(authUrl.toString());

    const timeout = setTimeout(() => rejectCode(new Error("Login timed out")), 5 * 60_000);
    const code = await codePromise.finally(() => clearTimeout(timeout));

    return await tokenRequest(token_endpoint, {
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
  } finally {
    server.close();
  }
}

async function tokenRequest(endpoint: string, body: Record<string, string>): Promise<Tokens> {
  const res = await fetch(endpoint, { method: "POST", body: new URLSearchParams(body) });
  if (!res.ok) throw new Error(`Token request failed: HTTP ${res.status}`);
  return (await res.json()) as Tokens;
}

/** Keeps an access token fresh by using the refresh token shortly before it expires. */
export function tokenSource(issuer: string, clientId: string, tokens: Tokens) {
  let current = tokens;
  return async (): Promise<string> => {
    const exp = decodeJwt(current.access_token).exp ?? 0;
    if (exp - Date.now() / 1000 < 30 && current.refresh_token) {
      const { token_endpoint } = await discover(issuer);
      current = await tokenRequest(token_endpoint, {
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: current.refresh_token,
      });
    }
    return current.access_token;
  };
}

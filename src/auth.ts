import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from "jose";

// Token verification. The identity provider is configuration, not code: issuer, audience
// and which claim holds the username. Works with any OIDC provider that publishes a
// discovery document (Keycloak locally; Entra ID is the same code with other values).

export interface OidcConfig {
  /** Exact "iss" value, e.g. http://localhost:58080/realms/scoped */
  issuer: string;
  /** Required "aud" value: this server. A token issued for another app is refused. */
  audience: string;
  /** Claim that holds the username, which must match employees.username. */
  usernameClaim: string;
}

export class AuthError extends Error {}

export interface TokenVerifier {
  verify(token: string): Promise<string>;
}

export function createVerifier(config: OidcConfig): TokenVerifier {
  let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

  // The key set URL comes from the provider's discovery document, fetched once.
  async function keys() {
    if (!jwks) {
      const res = await fetch(`${config.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`);
      if (!res.ok) throw new Error(`OIDC discovery failed: HTTP ${res.status}`);
      const doc = (await res.json()) as { issuer?: string; jwks_uri?: string };
      if (doc.issuer !== config.issuer || !doc.jwks_uri) {
        throw new Error("OIDC discovery document does not match the configured issuer");
      }
      jwks = createRemoteJWKSet(new URL(doc.jwks_uri));
    }
    return jwks;
  }

  return {
    /** Returns the username from a valid access token, or throws AuthError. */
    async verify(token: string): Promise<string> {
      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, await keys(), {
          issuer: config.issuer,
          audience: config.audience,
          // Asymmetric only: never accept "none" or an HMAC key guessed from the public key.
          algorithms: ["RS256", "PS256", "ES256"],
          requiredClaims: ["exp", "iat"],
          clockTolerance: 30,
        }));
      } catch (e) {
        if (e instanceof errors.JOSEError) throw new AuthError(`Invalid token: ${e.code}`);
        throw e;
      }
      const username = payload[config.usernameClaim];
      if (typeof username !== "string" || username === "") {
        throw new AuthError(`Token has no "${config.usernameClaim}" claim`);
      }
      return username;
    },
  };
}

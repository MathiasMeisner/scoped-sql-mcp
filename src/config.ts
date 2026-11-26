// Typed access to environment configuration. Fails fast on missing values.

export function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function loadConfig() {
  return {
    databaseUrl: required("DATABASE_URL"),
  };
}

/** HTTP mode: identity from a verified OIDC access token. */
export function loadHttpConfig() {
  return {
    ...loadConfig(),
    host: process.env["HTTP_HOST"] ?? "127.0.0.1",
    port: Number(process.env["HTTP_PORT"] ?? 3100),
    oidc: {
      issuer: required("OIDC_ISSUER"),
      audience: required("OIDC_AUDIENCE"),
      // Must be a claim users cannot change themselves, and the same value used when
      // employees are provisioned. preferred_username is safe in the Keycloak test realm
      // (username edits off); email is not (users may edit it). See README for Entra ID.
      usernameClaim: process.env["OIDC_USERNAME_CLAIM"] ?? "preferred_username",
    },
  };
}

export type Config = ReturnType<typeof loadConfig>;

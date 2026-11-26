// Typed access to environment configuration. Fails fast on missing values.

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function loadConfig() {
  return {
    databaseUrl: required("DATABASE_URL"),
    // Local stdio mode only: the identity comes from the environment of whoever starts the
    // server. Step 4 replaces this with a verified OIDC token over HTTP.
    devUsername: required("DEV_USERNAME"),
  };
}

export type Config = ReturnType<typeof loadConfig>;

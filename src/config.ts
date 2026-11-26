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
  };
}

export type Config = ReturnType<typeof loadConfig>;

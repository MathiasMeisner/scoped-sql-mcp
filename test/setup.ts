// Load .env for local runs. In CI the variables come from the environment.
try {
  process.loadEnvFile(".env");
} catch {
  // no .env file
}

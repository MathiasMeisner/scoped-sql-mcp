/**
 * At most `max` queries in flight per user. Counts the database work itself, not the HTTP
 * request: a query keeps running after its client disconnects, so a request-level limit
 * could be beaten by sending and aborting in a loop (found by the security reviewer).
 */
export class UserLimiter {
  private readonly inFlight = new Map<string, number>();

  constructor(private readonly max: number) {}

  /** Runs fn, or returns undefined at once if the user is at the limit. */
  async run<T>(username: string, fn: () => Promise<T>): Promise<T | undefined> {
    const n = this.inFlight.get(username) ?? 0;
    if (n >= this.max) return undefined;
    this.inFlight.set(username, n + 1);
    try {
      return await fn();
    } finally {
      const left = (this.inFlight.get(username) ?? 1) - 1;
      if (left === 0) this.inFlight.delete(username);
      else this.inFlight.set(username, left);
    }
  }
}

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs = 60_000
  ) {}

  public check(key: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const existing = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (existing.length >= this.maxRequests) {
      const oldest = existing[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.hits.set(key, existing);
      return { allowed: false, retryAfterSec };
    }
    existing.push(now);
    this.hits.set(key, existing);
    return { allowed: true, retryAfterSec: 0 };
  }
}

export class LoginLockoutTracker {
  private readonly failures = new Map<string, { count: number; lockedUntil: number }>();

  public isLocked(key: string): { locked: boolean; retryAfterSec: number } {
    const entry = this.failures.get(key);
    if (!entry) return { locked: false, retryAfterSec: 0 };
    const now = Date.now();
    if (entry.lockedUntil > now) {
      return {
        locked: true,
        retryAfterSec: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)),
      };
    }
    return { locked: false, retryAfterSec: 0 };
  }

  public recordFailure(key: string): void {
    const now = Date.now();
    const entry = this.failures.get(key) ?? { count: 0, lockedUntil: 0 };
    entry.count += 1;
    if (entry.count >= 5) {
      // Lock out for 5 minutes after 5 consecutive failed logins
      entry.lockedUntil = now + 5 * 60_000;
    }
    this.failures.set(key, entry);
  }

  public reset(key: string): void {
    this.failures.delete(key);
  }
}

/**
 * The login brute-force limiter, lifted out of the route in a.52 so it can be
 * tested with a clock instead of by making 8 real login attempts.
 *
 * Two things rate-s43 flagged, fixed here:
 *
 * 1. The key. The route used `x-forwarded-for.split(",")[0]` - the first
 *    value, which is whatever the caller wrote. A limit whose key is chosen
 *    by the person being limited is not a limit. See clientIp() in ./auth.
 *
 * 2. The eviction. At 5,000 entries the old code called `attempts.clear()`,
 *    wiping every window at once - so a flood of junk keys was also the reset
 *    button for the real one. Now expired windows are dropped first, and only
 *    if that is not enough does it evict the OLDEST entries, which are by
 *    definition the ones closest to expiring anyway.
 *
 * Still per-instance memory, deliberately: a determined distributed attacker
 * meets the passcode's entropy either way, and this closes the cheap single
 * source loop without putting a database write in front of the login page.
 */

export const WINDOW_MS = 15 * 60_000;
export const MAX_ATTEMPTS = 8;
export const MAX_KEYS = 5_000;

export class AttemptLimiter {
  private attempts = new Map<string, number[]>();

  constructor(
    private windowMs: number = WINDOW_MS,
    private maxAttempts: number = MAX_ATTEMPTS,
    private maxKeys: number = MAX_KEYS
  ) {}

  /** Live attempts in the window for a key, pruning as it goes. */
  count(key: string, now: number): number {
    const live = (this.attempts.get(key) ?? []).filter(
      (t) => now - t < this.windowMs
    );
    if (live.length) this.attempts.set(key, live);
    else this.attempts.delete(key);
    return live.length;
  }

  blocked(key: string, now: number): boolean {
    return this.count(key, now) >= this.maxAttempts;
  }

  fail(key: string, now: number): void {
    const live = (this.attempts.get(key) ?? []).filter(
      (t) => now - t < this.windowMs
    );
    live.push(now);
    this.attempts.set(key, live);
    this.evict(now);
  }

  /** A correct passcode clears that key's history, and only that key's. */
  succeed(key: string): void {
    this.attempts.delete(key);
  }

  size(): number {
    return this.attempts.size;
  }

  /**
   * Order matters here, and a test found out why. Evicting by AGE alone means
   * a flood of one-attempt junk keys pushes out the eight-attempt key that is
   * actually being brute forced - the attacker's noise becomes the attacker's
   * reset button, which is the same bug as the old attempts.clear(), just
   * slower. So: expired windows first, then FEWEST attempts first, and only
   * then oldest. The keys closest to being blocked are the last to go.
   */
  private evict(now: number): void {
    if (this.attempts.size <= this.maxKeys) return;
    for (const [k, times] of this.attempts)
      if (!times.some((t) => now - t < this.windowMs)) this.attempts.delete(k);
    if (this.attempts.size <= this.maxKeys) return;
    const ranked = [...this.attempts.entries()].sort(
      (a, b) => a[1].length - b[1].length || Math.max(...a[1]) - Math.max(...b[1])
    );
    for (const [k] of ranked.slice(0, this.attempts.size - this.maxKeys))
      this.attempts.delete(k);
  }
}

/** The process-wide limiter the login route uses. */
export const loginLimiter = new AttemptLimiter();

/**
 * Guards the paid LLM/voice endpoints (chat, transcribe, tts, token mints)
 * against a runaway loop or an abused passcode: 30 requests / minute per IP is
 * far above anything a real person does by hand, and a hard ceiling for a
 * script. In-memory per instance, like the login limiter — a first line, not
 * the whole defense; the real cost backstop is the vendor-side spend cap.
 */
export const paidLimiter = new AttemptLimiter(60_000, 30);

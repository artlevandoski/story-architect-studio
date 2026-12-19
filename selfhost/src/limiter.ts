/** A fixed one-minute window per key, in place of the Workers rate limiter. */
export class RateLimiter {
  private windows = new Map<string, { start: number; count: number }>();
  constructor(private max = 600, private period = 60_000) {}
  async limit({ key }: { key: string }): Promise<{ success: boolean }> {
    const now = Date.now();
    const w = this.windows.get(key);
    if (!w || now - w.start >= this.period) {
      this.windows.set(key, { start: now, count: 1 });
      return { success: true };
    }
    return { success: ++w.count <= this.max };
  }
}

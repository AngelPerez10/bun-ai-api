import { config } from '../config';

interface Entry {
  count: number;
  resetAt: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
}

/** Ventana fija por identificador (normalmente el id de la API key). */
export class RateLimiter {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {
    // unref: el temporizador no mantiene vivo el proceso (tests).
    setInterval(() => this.cleanup(), 60000).unref();
  }

  check(identifier: string, now = Date.now()): RateLimitResult {
    let entry = this.entries.get(identifier);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.entries.set(identifier, entry);
    }

    if (entry.count >= this.max) {
      return { allowed: false, limit: this.max, remaining: 0, resetAt: entry.resetAt };
    }

    entry.count++;
    return { allowed: true, limit: this.max, remaining: this.max - entry.count, resetAt: entry.resetAt };
  }

  private cleanup(now = Date.now()) {
    for (const [key, entry] of this.entries) {
      if (now > entry.resetAt) this.entries.delete(key);
    }
  }
}

export const rateLimiter = new RateLimiter(config.rateLimitMax, config.rateLimitWindowMs);

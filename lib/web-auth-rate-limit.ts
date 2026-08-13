import { createHash } from "node:crypto";

export const WEB_AUTH_INITIAL_COOLDOWN_SECONDS = 60;
export const WEB_AUTH_MAX_COOLDOWN_SECONDS = 15 * 60;
export const WEB_AUTH_FAILURE_RESET_SECONDS = 30 * 60;

const DEFAULT_MAX_CLIENTS = 10_000;

export interface WebAuthRateLimitStatus {
  failures: number;
  retryAfterSeconds: number;
}

interface ClientFailureState {
  failures: number;
  blockedUntil: number;
  lastFailureAt: number;
}

export class WebAuthRateLimiter {
  private readonly clients = new Map<string, ClientFailureState>();
  private readonly maxClients: number;

  constructor(maxClients = DEFAULT_MAX_CLIENTS) {
    this.maxClients = maxClients;
  }

  check(clientKey: string, now = Date.now()): WebAuthRateLimitStatus | null {
    const state = this.clients.get(clientKey);
    if (!state || state.blockedUntil <= now) return null;

    return {
      failures: state.failures,
      retryAfterSeconds: Math.max(1, Math.ceil((state.blockedUntil - now) / 1000)),
    };
  }

  recordFailure(clientKey: string, now = Date.now()): WebAuthRateLimitStatus {
    const activeLimit = this.check(clientKey, now);
    if (activeLimit) return activeLimit;

    this.prune(now);
    const previous = this.clients.get(clientKey);
    const resetAfterMs = WEB_AUTH_FAILURE_RESET_SECONDS * 1000;
    const failures = previous && now - previous.lastFailureAt < resetAfterMs
      ? previous.failures + 1
      : 1;
    const exponentialSeconds = WEB_AUTH_INITIAL_COOLDOWN_SECONDS * (2 ** (failures - 1));
    const retryAfterSeconds = Math.min(
      WEB_AUTH_MAX_COOLDOWN_SECONDS,
      exponentialSeconds,
    );

    this.ensureCapacity();
    this.clients.set(clientKey, {
      failures,
      blockedUntil: now + (retryAfterSeconds * 1000),
      lastFailureAt: now,
    });

    return { failures, retryAfterSeconds };
  }

  reset(clientKey: string): void {
    this.clients.delete(clientKey);
  }

  private prune(now: number): void {
    const resetAfterMs = WEB_AUTH_FAILURE_RESET_SECONDS * 1000;
    for (const [clientKey, state] of this.clients) {
      if (state.blockedUntil <= now && now - state.lastFailureAt >= resetAfterMs) {
        this.clients.delete(clientKey);
      }
    }
  }

  private ensureCapacity(): void {
    while (this.clients.size >= this.maxClients) {
      const oldestClientKey = this.clients.keys().next().value as string | undefined;
      if (!oldestClientKey) return;
      this.clients.delete(oldestClientKey);
    }
  }
}

function firstForwardedValue(value: string | null): string | null {
  const first = value?.split(",", 1)[0]?.trim();
  return first ? first.slice(0, 512) : null;
}

/**
 * cloudflared overwrites CF-Connecting-IP with the actual visitor address.
 * The server listens on loopback, so direct external clients cannot inject it.
 * Hashing avoids retaining raw visitor IPs in process memory.
 */
export function getWebAuthClientKey(request: Request): string {
  const clientAddress = firstForwardedValue(request.headers.get("cf-connecting-ip"))
    ?? firstForwardedValue(request.headers.get("x-forwarded-for"))
    ?? firstForwardedValue(request.headers.get("x-real-ip"))
    ?? "unknown-client";

  return createHash("sha256")
    .update("pi-web-auth-client\0", "utf8")
    .update(clientAddress.toLowerCase(), "utf8")
    .digest("base64url");
}

const globalAuthState = globalThis as typeof globalThis & {
  __piWebAuthRateLimiter?: WebAuthRateLimiter;
};

export const webAuthRateLimiter = globalAuthState.__piWebAuthRateLimiter
  ??= new WebAuthRateLimiter();

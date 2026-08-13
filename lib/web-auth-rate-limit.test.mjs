import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./web-auth-rate-limit.ts");
}

test("a wrong password enforces a one-minute client cooldown", async () => {
  const {
    WebAuthRateLimiter,
    WEB_AUTH_INITIAL_COOLDOWN_SECONDS,
  } = await loadSubject();
  const limiter = new WebAuthRateLimiter();
  const now = Date.UTC(2026, 7, 7, 12);

  assert.deepEqual(limiter.recordFailure("client", now), {
    failures: 1,
    retryAfterSeconds: WEB_AUTH_INITIAL_COOLDOWN_SECONDS,
  });
  assert.deepEqual(limiter.recordFailure("client", now + 1_000), {
    failures: 1,
    retryAfterSeconds: 59,
  });
  assert.equal(limiter.check("client", now + 60_000), null);
});

test("repeated failures back off exponentially without extending an active cooldown", async () => {
  const { WebAuthRateLimiter } = await loadSubject();
  const limiter = new WebAuthRateLimiter();
  const expectedCooldowns = [60, 120, 240, 480, 900, 900];
  let now = Date.UTC(2026, 7, 7, 12);

  for (const [index, expected] of expectedCooldowns.entries()) {
    const result = limiter.recordFailure("client", now);
    assert.equal(result.failures, index + 1);
    assert.equal(result.retryAfterSeconds, expected);
    now += expected * 1000;
  }
});

test("failure history expires and a successful login clears it", async () => {
  const {
    WebAuthRateLimiter,
    WEB_AUTH_FAILURE_RESET_SECONDS,
  } = await loadSubject();
  const limiter = new WebAuthRateLimiter();
  const now = Date.UTC(2026, 7, 7, 12);

  limiter.recordFailure("expired", now);
  assert.deepEqual(
    limiter.recordFailure("expired", now + (WEB_AUTH_FAILURE_RESET_SECONDS * 1000)),
    { failures: 1, retryAfterSeconds: 60 },
  );

  limiter.recordFailure("successful", now);
  limiter.reset("successful");
  assert.equal(limiter.check("successful", now), null);
  assert.deepEqual(limiter.recordFailure("successful", now), {
    failures: 1,
    retryAfterSeconds: 60,
  });
});

test("client keys prefer Cloudflare's visitor address and do not retain the raw IP", async () => {
  const { getWebAuthClientKey } = await loadSubject();
  const first = getWebAuthClientKey(new Request("https://pi.vcing.net/login", {
    headers: {
      "cf-connecting-ip": "203.0.113.10",
      "x-forwarded-for": "198.51.100.2",
    },
  }));
  const sameVisitor = getWebAuthClientKey(new Request("https://pi.vcing.net/login", {
    headers: {
      "cf-connecting-ip": "203.0.113.10",
      "x-forwarded-for": "198.51.100.99",
    },
  }));
  const otherVisitor = getWebAuthClientKey(new Request("https://pi.vcing.net/login", {
    headers: { "cf-connecting-ip": "203.0.113.11" },
  }));

  assert.equal(first, sameVisitor);
  assert.notEqual(first, otherVisitor);
  assert.doesNotMatch(first, /203\.0\.113\.10/);
});

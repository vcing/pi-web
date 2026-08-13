import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./web-auth.ts");
}

function authorization(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

test("enables password authentication only for a non-empty configured password", async () => {
  const { isWebPasswordEnabled } = await loadSubject();
  const previous = process.env.PI_WEB_PASSWORD;
  delete process.env.PI_WEB_PASSWORD;
  try {
    assert.equal(isWebPasswordEnabled(undefined), false);
    assert.equal(isWebPasswordEnabled(""), false);
    assert.equal(isWebPasswordEnabled("secret"), true);
  } finally {
    if (previous === undefined) delete process.env.PI_WEB_PASSWORD;
    else process.env.PI_WEB_PASSWORD = previous;
  }
});

test("accepts only the fixed pi username and configured password", async () => {
  const { isValidBasicAuthorization } = await loadSubject();
  assert.equal(isValidBasicAuthorization(authorization("pi", "secret"), "secret"), true);
  assert.equal(isValidBasicAuthorization(authorization("admin", "secret"), "secret"), false);
  assert.equal(isValidBasicAuthorization(authorization("pi", "wrong"), "secret"), false);
});

test("supports UTF-8 passwords and colons in the password", async () => {
  const { isValidBasicAuthorization } = await loadSubject();
  const password = "口令:with:colons";
  assert.equal(isValidBasicAuthorization(authorization("pi", password), password), true);
});

test("rejects missing, malformed, and non-canonical authorization values", async () => {
  const { isValidBasicAuthorization } = await loadSubject();
  const valid = authorization("pi", "secret");

  assert.equal(isValidBasicAuthorization(null, "secret"), false);
  assert.equal(isValidBasicAuthorization("Bearer token", "secret"), false);
  assert.equal(isValidBasicAuthorization("Basic !!!", "secret"), false);
  assert.equal(isValidBasicAuthorization(`${valid}!`, "secret"), false);
  assert.equal(isValidBasicAuthorization(
    `Basic ${Buffer.from("missing-separator", "utf8").toString("base64")}`,
    "secret",
  ), false);
});

test("does not authenticate when password protection is disabled", async () => {
  const { isValidBasicAuthorization } = await loadSubject();
  assert.equal(isValidBasicAuthorization(authorization("pi", ""), ""), false);
  assert.equal(isValidBasicAuthorization(authorization("pi", "secret"), undefined), false);
});

test("creates a persistent session token valid for 30 days", async () => {
  const {
    createWebSessionToken,
    isValidWebSessionToken,
    PI_WEB_SESSION_TTL_SECONDS,
  } = await loadSubject();
  const now = Date.UTC(2026, 7, 6, 12);
  const token = createWebSessionToken("secret", now);

  assert.equal(PI_WEB_SESSION_TTL_SECONDS, 30 * 24 * 60 * 60);
  assert.equal(isValidWebSessionToken(token, "secret", now), true);
  assert.equal(
    isValidWebSessionToken(
      token,
      "secret",
      now + (PI_WEB_SESSION_TTL_SECONDS * 1000) - 1,
    ),
    true,
  );
  assert.equal(
    isValidWebSessionToken(
      token,
      "secret",
      now + (PI_WEB_SESSION_TTL_SECONDS * 1000),
    ),
    false,
  );
});

test("rejects session tokens with the wrong password or modified contents", async () => {
  const { createWebSessionToken, isValidWebSessionToken } = await loadSubject();
  const now = Date.UTC(2026, 7, 6, 12);
  const token = createWebSessionToken("secret", now);
  const tampered = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;

  assert.equal(isValidWebSessionToken(token, "wrong", now), false);
  assert.equal(isValidWebSessionToken(tampered, "secret", now), false);
  assert.equal(isValidWebSessionToken("malformed", "secret", now), false);
  assert.equal(isValidWebSessionToken(undefined, "secret", now), false);
});

test("requires a password before creating a persistent session", async () => {
  const { createWebSessionToken } = await loadSubject();
  assert.throws(() => createWebSessionToken(""), /non-empty password/);
});

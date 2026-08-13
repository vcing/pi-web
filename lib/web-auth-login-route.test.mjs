import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@": projectRoot } });
const { POST } = await jiti.import("../app/api/web-auth/login/route.ts");
const previousPassword = process.env.PI_WEB_PASSWORD;
const previousAllowedHosts = process.env.PI_WEB_ALLOWED_HOSTS;

before(() => {
  process.env.PI_WEB_PASSWORD = "secret";
  process.env.PI_WEB_ALLOWED_HOSTS = "pi.vcing.net";
});

after(() => {
  if (previousPassword === undefined) {
    delete process.env.PI_WEB_PASSWORD;
  } else {
    process.env.PI_WEB_PASSWORD = previousPassword;
  }
  if (previousAllowedHosts === undefined) {
    delete process.env.PI_WEB_ALLOWED_HOSTS;
  } else {
    process.env.PI_WEB_ALLOWED_HOSTS = previousAllowedHosts;
  }
});

function loginRequest({
  password = "secret",
  next = "/",
  clientIp,
} = {}) {
  const formData = new FormData();
  formData.set("password", password);
  formData.set("next", next);
  return new NextRequest(
    `http://localhost:30141/api/web-auth/login?${new URLSearchParams({ next })}`,
    {
      method: "POST",
      headers: {
        host: "pi.vcing.net",
        "x-forwarded-proto": "https",
        "cf-connecting-ip": clientIp,
      },
      body: formData,
    },
  );
}

test("successful login uses the external Host instead of the proxy's localhost URL", async () => {
  const response = await POST(loginRequest({
    next: "/?session=abc",
    clientIp: "198.51.100.201",
  }));

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://pi.vcing.net/?session=abc");
  assert.doesNotMatch(response.headers.get("location"), /localhost/);
  assert.match(response.headers.get("set-cookie"), /^pi_web_session=v1\./);
  assert.match(response.headers.get("set-cookie"), /Secure/);
});

test("one wrong password starts a one-minute cooldown for that client", async () => {
  const clientIp = "198.51.100.202";
  const failed = await POST(loginRequest({
    password: "wrong",
    next: "/kids/realtime-test",
    clientIp,
  }));
  const failedLocation = new URL(failed.headers.get("location"), "https://pi.vcing.net");

  assert.equal(failed.status, 303);
  assert.equal(failed.headers.get("retry-after"), "60");
  assert.equal(failedLocation.pathname, "/login");
  assert.equal(failedLocation.searchParams.get("error"), "1");
  assert.equal(failedLocation.searchParams.get("retryAfter"), "60");
  assert.equal(failedLocation.searchParams.get("next"), "/kids/realtime-test");

  const blocked = await POST(loginRequest({ clientIp, next: "/kids/realtime-test" }));
  const blockedLocation = new URL(blocked.headers.get("location"), "https://pi.vcing.net");
  assert.equal(blocked.status, 303);
  assert.equal(blockedLocation.searchParams.get("rateLimited"), "1");
  assert.equal(blocked.headers.get("set-cookie"), null);
});

test("a failed client does not globally lock out another visitor", async () => {
  await POST(loginRequest({ password: "wrong", clientIp: "198.51.100.203" }));
  const response = await POST(loginRequest({ clientIp: "198.51.100.204" }));

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://pi.vcing.net/");
  assert.match(response.headers.get("set-cookie"), /^pi_web_session=v1\./);
});

test("unsafe return targets are reduced to the local root", async () => {
  const response = await POST(loginRequest({
    next: "//attacker.example/path",
    clientIp: "198.51.100.205",
  }));

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "https://pi.vcing.net/");
});

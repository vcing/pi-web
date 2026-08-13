import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@": projectRoot } });
const { proxy } = await jiti.import("../proxy.ts");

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

function request(path = "/", headers = {}) {
  return new NextRequest(`https://localhost${path}`, {
    headers: { host: "localhost", ...headers },
  });
}

function authorization(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

test("successful Basic Auth creates a secure persistent session cookie", () => {
  const response = proxy(request("/", {
    authorization: authorization("pi", "secret"),
  }));
  const setCookie = response.headers.get("set-cookie");

  assert.equal(response.status, 200);
  assert.match(setCookie, /^pi_web_session=v1\./);
  assert.match(setCookie, /Max-Age=2592000/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=lax/);
});

test("persistent session cookie authenticates without an Authorization header", () => {
  const loginResponse = proxy(request("/", {
    authorization: authorization("pi", "secret"),
  }));
  const cookie = loginResponse.headers.get("set-cookie").split(";", 1)[0];
  const response = proxy(request("/", { cookie }));

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("set-cookie"), null);
});

test("unauthenticated pages redirect to the login form and remove stale cookies", () => {
  const missing = proxy(request("/?session=abc"));
  const invalid = proxy(request("/", { cookie: "pi_web_session=invalid" }));

  assert.equal(missing.status, 307);
  assert.equal(
    missing.headers.get("location"),
    "https://localhost/login?next=%2F%3Fsession%3Dabc",
  );
  assert.equal(invalid.status, 307);
  assert.match(invalid.headers.get("set-cookie"), /pi_web_session=;/);
  assert.match(invalid.headers.get("set-cookie"), /Expires=Thu, 01 Jan 1970/);
});

test("reverse-proxied pages redirect to the allow-listed external host", () => {
  const response = proxy(new NextRequest("https://localhost:30141/?session=abc", {
    headers: {
      host: "pi.vcing.net",
      "x-forwarded-proto": "https",
    },
  }));

  assert.equal(response.status, 307);
  assert.equal(
    response.headers.get("location"),
    "https://pi.vcing.net/login?next=%2F%3Fsession%3Dabc",
  );
});

test("unauthenticated APIs retain the Basic Auth challenge", () => {
  const response = proxy(request("/api/sessions"));

  assert.equal(response.status, 401);
  assert.equal(
    response.headers.get("www-authenticate"),
    'Basic realm="Pi Web", charset="UTF-8"',
  );
});

test("invalid Basic Auth is throttled without globally locking other clients", () => {
  const clientHeaders = {
    authorization: authorization("pi", "wrong"),
    "cf-connecting-ip": "198.51.100.210",
  };
  const failed = proxy(request("/api/sessions", clientHeaders));
  const blocked = proxy(request("/api/sessions", clientHeaders));
  const otherClient = proxy(request("/api/sessions", {
    authorization: authorization("pi", "secret"),
    "cf-connecting-ip": "198.51.100.211",
  }));

  assert.equal(failed.status, 401);
  assert.equal(failed.headers.get("retry-after"), "60");
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("www-authenticate"), null);
  assert.equal(otherClient.status, 200);
});

test("the login page and login submission endpoint are public", () => {
  assert.equal(proxy(request("/login")).status, 200);
  assert.equal(proxy(request("/api/web-auth/login")).status, 200);
});

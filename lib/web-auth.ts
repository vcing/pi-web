import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export const PI_WEB_AUTH_USERNAME = "pi";
export const PI_WEB_SESSION_COOKIE = "pi_web_session";
export const PI_WEB_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

const SESSION_TOKEN_VERSION = "v1";
const SESSION_NONCE_BYTES = 16;

function hashSecret(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function secretsEqual(actual: string, expected: string): boolean {
  return timingSafeEqual(hashSecret(actual), hashSecret(expected));
}

export function isWebPasswordEnabled(
  password: string | undefined = process.env.PI_WEB_PASSWORD,
): password is string {
  return typeof password === "string" && password.length > 0;
}

export function isValidWebPassword(
  suppliedPassword: string,
  password = process.env.PI_WEB_PASSWORD,
): boolean {
  return isWebPasswordEnabled(password) && secretsEqual(suppliedPassword, password);
}

export function isValidBasicAuthorization(
  authorization: string | null,
  password = process.env.PI_WEB_PASSWORD,
): boolean {
  if (!isWebPasswordEnabled(password) || !authorization) return false;

  const match = /^Basic\s+(\S+)$/i.exec(authorization);
  if (!match) return false;

  let credentials: string;
  try {
    const decoded = Buffer.from(match[1], "base64");
    if (decoded.toString("base64") !== match[1]) return false;
    credentials = new TextDecoder("utf-8", { fatal: true }).decode(decoded);
  } catch {
    return false;
  }

  const separator = credentials.indexOf(":");
  if (separator === -1) return false;

  const username = credentials.slice(0, separator);
  const suppliedPassword = credentials.slice(separator + 1);
  const usernameMatches = secretsEqual(username, PI_WEB_AUTH_USERNAME);
  const passwordMatches = isValidWebPassword(suppliedPassword, password);
  return usernameMatches && passwordMatches;
}

function signSessionPayload(payload: string, password: string): Buffer {
  return createHmac("sha256", password)
    .update("pi-web-session\0", "utf8")
    .update(payload, "utf8")
    .digest();
}

export function createWebSessionToken(
  password: string,
  now = Date.now(),
): string {
  if (!isWebPasswordEnabled(password)) {
    throw new Error("A non-empty password is required to create a web session");
  }

  const expiresAt = Math.floor(now / 1000) + PI_WEB_SESSION_TTL_SECONDS;
  const nonce = randomBytes(SESSION_NONCE_BYTES).toString("base64url");
  const payload = `${SESSION_TOKEN_VERSION}.${expiresAt}.${nonce}`;
  const signature = signSessionPayload(payload, password).toString("base64url");
  return `${payload}.${signature}`;
}

export function isValidWebSessionToken(
  token: string | undefined,
  password = process.env.PI_WEB_PASSWORD,
  now = Date.now(),
): boolean {
  if (!isWebPasswordEnabled(password) || !token) return false;

  const match = /^v1\.([1-9]\d*)\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return false;

  const expiresAt = Number(match[1]);
  if (
    !Number.isSafeInteger(expiresAt)
    || expiresAt <= Math.floor(now / 1000)
  ) {
    return false;
  }

  const payload = `${SESSION_TOKEN_VERSION}.${match[1]}.${match[2]}`;
  const expected = signSessionPayload(payload, password);
  const actual = Buffer.from(match[3], "base64url");
  return actual.toString("base64url") === match[3]
    && actual.length === expected.length
    && timingSafeEqual(actual, expected);
}

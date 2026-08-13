import { NextRequest, NextResponse } from "next/server";
import { parseFormDataWithinLimit } from "@/lib/bounded-form-data";
import {
  getWebAuthClientKey,
  type WebAuthRateLimitStatus,
  webAuthRateLimiter,
} from "@/lib/web-auth-rate-limit";
import { redirectToLocalPath } from "@/lib/web-auth-response";
import {
  isValidWebPassword,
  isWebPasswordEnabled,
} from "@/lib/web-auth";
import { setWebSessionCookie } from "@/lib/web-auth-cookie";

const MAX_LOGIN_BODY_BYTES = 16 * 1024;
const MAX_PASSWORD_INPUT_LENGTH = 4 * 1024;

function safeNextPath(value: FormDataEntryValue | null): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) {
    return "/";
  }

  try {
    const parsed = new URL(value, "https://pi-web.local");
    if (parsed.origin !== "https://pi-web.local") return "/";
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

function loginFailureResponse(
  request: Request,
  nextPath: string,
  rateLimit: WebAuthRateLimitStatus,
  reason: "invalid" | "rate-limited",
): NextResponse {
  const params = new URLSearchParams({
    next: nextPath,
    retryAfter: String(rateLimit.retryAfterSeconds),
  });
  params.set(reason === "invalid" ? "error" : "rateLimited", "1");

  const response = redirectToLocalPath(request, `/login?${params.toString()}`, 303);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Retry-After", String(rateLimit.retryAfterSeconds));
  return response;
}

export async function POST(request: NextRequest) {
  const configuredPassword = process.env.PI_WEB_PASSWORD;
  if (!isWebPasswordEnabled(configuredPassword)) {
    return redirectToLocalPath(request, "/", 303);
  }

  const requestUrl = new URL(request.url);
  const queryNext = requestUrl.searchParams.get("next");
  let nextPath = safeNextPath(queryNext);
  const clientKey = getWebAuthClientKey(request);
  const activeRateLimit = webAuthRateLimiter.check(clientKey);
  if (activeRateLimit) {
    return loginFailureResponse(request, nextPath, activeRateLimit, "rate-limited");
  }

  let formData: FormData;
  try {
    formData = await parseFormDataWithinLimit(request, MAX_LOGIN_BODY_BYTES);
  } catch {
    const rateLimit = webAuthRateLimiter.recordFailure(clientKey);
    return loginFailureResponse(request, nextPath, rateLimit, "invalid");
  }

  if (queryNext === null) {
    nextPath = safeNextPath(formData.get("next"));
  }
  const suppliedPassword = formData.get("password");
  if (
    typeof suppliedPassword !== "string"
    || suppliedPassword.length > MAX_PASSWORD_INPUT_LENGTH
    || !isValidWebPassword(suppliedPassword, configuredPassword)
  ) {
    const rateLimit = webAuthRateLimiter.recordFailure(clientKey);
    return loginFailureResponse(request, nextPath, rateLimit, "invalid");
  }

  webAuthRateLimiter.reset(clientKey);
  const response = redirectToLocalPath(request, nextPath, 303);
  response.headers.set("Cache-Control", "no-store");
  setWebSessionCookie(response, request, configuredPassword);
  return response;
}

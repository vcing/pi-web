import { NextResponse, type NextRequest } from "next/server";
import {
  isApiRequestAllowed,
  isApiRequestHostAllowed,
} from "@/lib/request-security";
import {
  getWebAuthClientKey,
  type WebAuthRateLimitStatus,
  webAuthRateLimiter,
} from "@/lib/web-auth-rate-limit";
import { redirectToLocalPath } from "@/lib/web-auth-response";
import {
  isValidBasicAuthorization,
  isValidWebSessionToken,
  isWebPasswordEnabled,
  PI_WEB_SESSION_COOKIE,
} from "@/lib/web-auth";
import {
  clearWebSessionCookie,
  setWebSessionCookie,
} from "@/lib/web-auth-cookie";

function isBasicAuthenticationAttempt(authorization: string | null): boolean {
  return /^Basic(?:\s|$)/i.test(authorization ?? "");
}

function loginRedirect(
  request: NextRequest,
  sessionToken: string | undefined,
  failure?: { rateLimit: WebAuthRateLimitStatus; reason: "invalid" | "rate-limited" },
): NextResponse {
  const params = new URLSearchParams({
    next: `${request.nextUrl.pathname}${request.nextUrl.search}`,
  });
  if (failure) {
    params.set(failure.reason === "invalid" ? "error" : "rateLimited", "1");
    params.set("retryAfter", String(failure.rateLimit.retryAfterSeconds));
  }

  const response = redirectToLocalPath(request, `/login?${params.toString()}`);
  response.headers.set("Cache-Control", "no-store");
  if (failure) {
    response.headers.set("Retry-After", String(failure.rateLimit.retryAfterSeconds));
  }
  if (sessionToken) clearWebSessionCookie(response);
  return response;
}

function apiAuthenticationFailure(
  failure?: { rateLimit: WebAuthRateLimitStatus; blocked: boolean },
): NextResponse {
  const blocked = failure?.blocked === true;
  const headers: Record<string, string> = {
    "Cache-Control": "no-store",
  };
  if (!blocked) {
    headers["WWW-Authenticate"] = 'Basic realm="Pi Web", charset="UTF-8"';
  }
  if (failure) {
    headers["Retry-After"] = String(failure.rateLimit.retryAfterSeconds);
  }

  return new NextResponse(
    blocked ? "Too many authentication attempts" : "Authentication required",
    { status: blocked ? 429 : 401, headers },
  );
}

export function proxy(request: NextRequest) {
  const isApiRequest = request.nextUrl.pathname === "/api"
    || request.nextUrl.pathname.startsWith("/api/");
  const isTrustedRequest = isApiRequest
    ? isApiRequestAllowed(request)
    : isApiRequestHostAllowed(request);

  if (!isTrustedRequest) {
    if (!isApiRequest) {
      return new NextResponse("Untrusted request", { status: 403 });
    }
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }

  const password = process.env.PI_WEB_PASSWORD;
  if (!isWebPasswordEnabled(password)) {
    return NextResponse.next();
  }

  const isLoginRequest = request.nextUrl.pathname === "/login"
    || request.nextUrl.pathname === "/api/web-auth/login";
  if (isLoginRequest) {
    return NextResponse.next();
  }

  const sessionToken = request.cookies.get(PI_WEB_SESSION_COOKIE)?.value;
  if (isValidWebSessionToken(sessionToken, password)) {
    return NextResponse.next();
  }

  const authorization = request.headers.get("authorization");
  const isBasicAttempt = isBasicAuthenticationAttempt(authorization);
  const clientKey = getWebAuthClientKey(request);
  if (isBasicAttempt) {
    const activeRateLimit = webAuthRateLimiter.check(clientKey);
    if (activeRateLimit) {
      if (!isApiRequest) {
        return loginRedirect(request, sessionToken, {
          rateLimit: activeRateLimit,
          reason: "rate-limited",
        });
      }
      return apiAuthenticationFailure({ rateLimit: activeRateLimit, blocked: true });
    }

    if (isValidBasicAuthorization(authorization, password)) {
      webAuthRateLimiter.reset(clientKey);
      const response = NextResponse.next();
      setWebSessionCookie(response, request, password);
      return response;
    }

    const rateLimit = webAuthRateLimiter.recordFailure(clientKey);
    if (!isApiRequest) {
      return loginRedirect(request, sessionToken, { rateLimit, reason: "invalid" });
    }
    return apiAuthenticationFailure({ rateLimit, blocked: false });
  }

  if (!isApiRequest) {
    return loginRedirect(request, sessionToken);
  }

  return apiAuthenticationFailure();
}

export const config = { matcher: ["/", "/login", "/api/:path*", "/kids/:path*"] };

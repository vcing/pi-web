import { NextResponse } from "next/server";
import { isApiRequestHostAllowed } from "@/lib/request-security";

type RedirectStatus = 301 | 302 | 303 | 307 | 308;

function requestProtocol(request: Request): "http:" | "https:" {
  const forwarded = request.headers.get("x-forwarded-proto")
    ?.split(",", 1)[0]
    ?.trim()
    .toLowerCase();
  if (forwarded === "https" || forwarded === "http") return `${forwarded}:`;

  return new URL(request.url).protocol === "https:" ? "https:" : "http:";
}

/**
 * Next.js can expose its internal localhost URL behind a reverse proxy, but its
 * production redirect implementation rejects relative URLs. Rebuild the
 * external origin from the already allow-listed Host header instead of using
 * request.url, then keep the destination constrained to a local path.
 */
export function redirectToLocalPath(
  request: Request,
  path: string,
  status: RedirectStatus = 307,
): NextResponse {
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new Error("Authentication redirects require a local absolute path");
  }
  if (!isApiRequestHostAllowed(request)) {
    throw new Error("Authentication redirect rejected an untrusted Host header");
  }

  const host = request.headers.get("host");
  if (!host) throw new Error("Authentication redirect requires a Host header");
  const externalUrl = new URL(path, `${requestProtocol(request)}//${host}`);
  return NextResponse.redirect(externalUrl, status);
}

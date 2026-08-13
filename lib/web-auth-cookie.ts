import type { NextRequest, NextResponse } from "next/server";
import {
  createWebSessionToken,
  PI_WEB_SESSION_COOKIE,
  PI_WEB_SESSION_TTL_SECONDS,
} from "@/lib/web-auth";

function isSecureRequest(request: NextRequest): boolean {
  return request.nextUrl.protocol === "https:"
    || request.headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim() === "https";
}

export function setWebSessionCookie(
  response: NextResponse,
  request: NextRequest,
  password: string,
): void {
  response.cookies.set({
    name: PI_WEB_SESSION_COOKIE,
    value: createWebSessionToken(password),
    httpOnly: true,
    secure: isSecureRequest(request),
    sameSite: "lax",
    path: "/",
    maxAge: PI_WEB_SESSION_TTL_SECONDS,
  });
}

export function clearWebSessionCookie(response: NextResponse): void {
  response.cookies.delete(PI_WEB_SESSION_COOKIE);
}

import { NextResponse } from "next/server";
import { markSessionViewed } from "@/lib/bark-read";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { isValidSessionId } from "@/lib/session-file-references-core";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }

  try {
    const body = await req.json() as { sessionId?: unknown };
    const sessionId = typeof body.sessionId === "string" ? body.sessionId : null;
    if (!isValidSessionId(sessionId)) {
      return NextResponse.json({ error: "Valid sessionId required" }, { status: 400 });
    }

    return NextResponse.json({ success: true, ...(await markSessionViewed(sessionId)) });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 502 },
    );
  }
}

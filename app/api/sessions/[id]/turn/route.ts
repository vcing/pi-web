import { NextResponse } from "next/server";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { buildSessionContext, resolveSessionPath } from "@/lib/session-reader";
import { buildDeferredProcessPayload } from "@/lib/session-window";

/**
 * GET /api/sessions/[id]/turn?anchorEntryId=...&leafId=...
 *
 * Loads the process messages hidden behind one collapsed turn. Thinking is
 * intentionally included because this request is user-triggered; historical
 * tool-result base64 images remain omitted to keep the response bounded.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const searchParams = new URL(req.url).searchParams;
  const anchorEntryId = searchParams.get("anchorEntryId");
  const leafId = searchParams.get("leafId") ?? undefined;
  if (!anchorEntryId) {
    return NextResponse.json({ error: "anchorEntryId is required" }, { status: 400 });
  }

  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const session = SessionManager.open(filePath);
    const context = buildSessionContext(session.getEntries() as never, leafId, {
      deferThinking: false,
      deferToolResultImages: true,
      deferImages: true,
    });
    const process = buildDeferredProcessPayload(context, anchorEntryId);
    if (!process) {
      return NextResponse.json({ error: "Turn not found on the active branch" }, { status: 404 });
    }

    return NextResponse.json(process);
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

import { statSync } from "node:fs";
import { NextResponse } from "next/server";
import {
  getSessionEntries,
  resolveSessionPath,
} from "@/lib/session-reader";
import { getBase64ImagePayload } from "@/lib/session-media";
import type { SessionEntry } from "@/lib/types";

export const runtime = "nodejs";

let cachedEntries: {
  filePath: string;
  mtimeMs: number;
  size: number;
  promise: Promise<SessionEntry[]>;
} | null = null;

function getCachedEntries(filePath: string): Promise<SessionEntry[]> {
  const stat = statSync(filePath);
  if (
    cachedEntries
    && cachedEntries.filePath === filePath
    && cachedEntries.mtimeMs === stat.mtimeMs
    && cachedEntries.size === stat.size
  ) {
    return cachedEntries.promise;
  }

  const promise = Promise.resolve().then(() => getSessionEntries(filePath));
  cachedEntries = { filePath, mtimeMs: stat.mtimeMs, size: stat.size, promise };
  void promise.catch(() => {
    if (cachedEntries?.promise === promise) cachedEntries = null;
  });
  return promise;
}

function getImageBlock(entry: SessionEntry, blockIndex: number): unknown {
  if (entry.type !== "message") return null;
  const content = (entry.message as { content?: unknown }).content;
  if (!Array.isArray(content)) return null;
  return content[blockIndex] ?? null;
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; entryId: string }> },
) {
  const { id, entryId } = await params;
  const blockIndexParam = new URL(req.url).searchParams.get("blockIndex");
  const blockIndex = blockIndexParam === null ? Number.NaN : Number(blockIndexParam);
  if (!Number.isSafeInteger(blockIndex) || blockIndex < 0) {
    return NextResponse.json({ error: "Valid blockIndex is required" }, { status: 400 });
  }

  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) return NextResponse.json({ error: "Session not found" }, { status: 404 });

    const entries = await getCachedEntries(filePath);
    const entry = entries.find((candidate) => candidate.id === entryId);
    if (!entry) return NextResponse.json({ error: "Session entry not found" }, { status: 404 });

    const payload = getBase64ImagePayload(getImageBlock(entry, blockIndex));
    if (!payload) return NextResponse.json({ error: "Base64 image not found" }, { status: 404 });

    const mimeType = payload.mimeType?.startsWith("image/")
      ? payload.mimeType
      : "application/octet-stream";
    const image = Buffer.from(payload.data, "base64");
    return new NextResponse(new Uint8Array(image), {
      status: 200,
      headers: {
        "Content-Type": mimeType,
        "Content-Length": String(image.byteLength),
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import { parseOssImageMarker } from "@/lib/oss-image-ref";
import { createOssDownloadUrl } from "@/lib/oss-storage";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const marker = new URL(request.url).searchParams.get("marker");
    const reference = parseOssImageMarker(marker);
    if (!reference) {
      return NextResponse.json({ error: "Invalid OSS image reference" }, { status: 400 });
    }

    const signedUrl = await createOssDownloadUrl(reference);
    const response = NextResponse.redirect(signedUrl, 307);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("X-Content-Type-Options", "nosniff");
    return response;
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

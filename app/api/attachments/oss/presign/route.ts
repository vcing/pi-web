import { NextResponse } from "next/server";
import {
  MAX_ATTACHED_IMAGE_BYTES,
} from "@/lib/image-attachments";
import {
  createOssImageMarker,
  type OssImageReference,
} from "@/lib/oss-image-ref";
import {
  createOssImageObjectKey,
  createOssUploadUrl,
} from "@/lib/oss-storage";

export const runtime = "nodejs";

const SUPPORTED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

interface PresignRequest {
  fileName?: unknown;
  mimeType?: unknown;
  size?: unknown;
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as PresignRequest;
    const fileName = typeof body.fileName === "string" ? body.fileName.slice(0, 255) : "image";
    const mimeType = typeof body.mimeType === "string" ? body.mimeType.toLowerCase() : "";
    const size = typeof body.size === "number" ? body.size : Number.NaN;

    if (!SUPPORTED_IMAGE_TYPES.has(mimeType)) {
      return NextResponse.json(
        { error: "Only JPEG, PNG, WebP, and GIF images are supported" },
        { status: 400 },
      );
    }
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_ATTACHED_IMAGE_BYTES) {
      return NextResponse.json(
        { error: `Each image must be ${MAX_ATTACHED_IMAGE_BYTES / (1024 * 1024)}MB or smaller` },
        { status: 413 },
      );
    }

    const key = createOssImageObjectKey(mimeType);
    const reference: OssImageReference = { key, mimeType, size, name: fileName };
    const uploadUrl = await createOssUploadUrl(key, mimeType);
    const marker = createOssImageMarker(reference);

    return NextResponse.json({
      uploadUrl,
      uploadHeaders: { "Content-Type": mimeType },
      marker,
      previewUrl: `/api/attachments/oss/object?marker=${encodeURIComponent(marker)}`,
      reference,
    }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

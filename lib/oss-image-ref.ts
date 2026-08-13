export const OSS_IMAGE_MARKER_PREFIX = "pi-web-oss-image:v1:";

export interface OssImageReference {
  key: string;
  mimeType: string;
  size: number;
  name?: string;
}

function isSafeObjectKey(key: string): boolean {
  return key.length > 0
    && key.length <= 1024
    && !key.startsWith("/")
    && !key.includes("\\")
    && !key.split("/").includes("..");
}

export function createOssImageMarker(reference: OssImageReference): string {
  return `${OSS_IMAGE_MARKER_PREFIX}${encodeURIComponent(JSON.stringify({
    k: reference.key,
    m: reference.mimeType,
    s: reference.size,
    ...(reference.name ? { n: reference.name } : {}),
  }))}`;
}

export function parseOssImageMarker(value: unknown): OssImageReference | null {
  if (typeof value !== "string" || !value.startsWith(OSS_IMAGE_MARKER_PREFIX)) return null;

  try {
    const decoded = JSON.parse(decodeURIComponent(value.slice(OSS_IMAGE_MARKER_PREFIX.length))) as {
      k?: unknown;
      m?: unknown;
      s?: unknown;
      n?: unknown;
    };
    if (
      typeof decoded.k !== "string"
      || !isSafeObjectKey(decoded.k)
      || typeof decoded.m !== "string"
      || !decoded.m.startsWith("image/")
      || typeof decoded.s !== "number"
      || !Number.isSafeInteger(decoded.s)
      || decoded.s <= 0
      || decoded.s > 1024 * 1024 * 1024
      || (decoded.n !== undefined && typeof decoded.n !== "string")
    ) {
      return null;
    }
    return {
      key: decoded.k,
      mimeType: decoded.m,
      size: decoded.s,
      ...(decoded.n ? { name: decoded.n.slice(0, 255) } : {}),
    };
  } catch {
    return null;
  }
}

export function isOssImageMarker(value: unknown): boolean {
  return parseOssImageMarker(value) !== null;
}

export function getOssImagePreviewPath(marker: string): string {
  return `/api/attachments/oss/object?marker=${encodeURIComponent(marker)}`;
}

function markerFromDataUrl(value: string): string | null {
  if (!value.startsWith("data:image/")) return null;
  const comma = value.indexOf(",");
  if (comma < 0) return null;
  const marker = value.slice(comma + 1);
  return isOssImageMarker(marker) ? marker : null;
}

/**
 * Pi currently serializes every image as a base64 data URL. OSS-backed image
 * blocks carry a small marker in the data field; replace those generated data
 * URLs with fresh provider-readable URLs immediately before an OpenAI request.
 */
export async function replaceOssImageMarkersInPayload(
  payload: unknown,
  sign: (reference: OssImageReference) => Promise<string>,
): Promise<unknown> {
  const signedUrls = new Map<string, Promise<string>>();

  const visit = async (value: unknown): Promise<unknown> => {
    if (typeof value === "string") {
      const marker = markerFromDataUrl(value);
      if (!marker) return value;
      const reference = parseOssImageMarker(marker);
      if (!reference) return value;
      let signed = signedUrls.get(marker);
      if (!signed) {
        signed = sign(reference);
        signedUrls.set(marker, signed);
      }
      return signed;
    }
    if (Array.isArray(value)) return Promise.all(value.map(visit));
    if (!value || typeof value !== "object") return value;

    const entries = await Promise.all(
      Object.entries(value as Record<string, unknown>)
        .map(async ([key, entry]) => [key, await visit(entry)] as const),
    );
    return Object.fromEntries(entries);
  };

  return visit(payload);
}

export function payloadContainsOssImageMarker(payload: unknown): boolean {
  if (typeof payload === "string") {
    return payload.includes(OSS_IMAGE_MARKER_PREFIX);
  }
  if (Array.isArray(payload)) return payload.some(payloadContainsOssImageMarker);
  if (!payload || typeof payload !== "object") return false;
  return Object.values(payload as Record<string, unknown>).some(payloadContainsOssImageMarker);
}

import { parseOssImageMarker } from "./oss-image-ref.ts";

export const MAX_ATTACHED_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_TOTAL_ATTACHED_IMAGE_BYTES = 40 * 1024 * 1024;
export const MAX_ATTACHED_IMAGES = 10;

export interface Base64ImageAttachment {
  data: string;
  mimeType: string;
}

function isBase64DataChar(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a)
    || (code >= 0x61 && code <= 0x7a)
    || (code >= 0x30 && code <= 0x39)
    || code === 0x2b
    || code === 0x2f;
}

export function getBase64DecodedByteLength(data: string): number | null {
  if (!data || data.length % 4 !== 0) return null;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const dataEnd = data.length - padding;
  for (let index = 0; index < dataEnd; index += 1) {
    if (!isBase64DataChar(data.charCodeAt(index))) return null;
  }
  for (let index = dataEnd; index < data.length; index += 1) {
    if (data[index] !== "=") return null;
  }
  return (data.length / 4) * 3 - padding;
}

export function getImageAttachmentByteLength(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  const image = value as Partial<Base64ImageAttachment>;
  if (typeof image.data !== "string" || typeof image.mimeType !== "string" || !image.mimeType.startsWith("image/")) {
    return null;
  }
  const ossReference = parseOssImageMarker(image.data);
  if (ossReference) {
    return ossReference.mimeType === image.mimeType ? ossReference.size : null;
  }
  return getBase64DecodedByteLength(image.data);
}

export function isBase64ImageWithinLimits(value: unknown): value is Base64ImageAttachment {
  if (!value || typeof value !== "object") return false;
  const image = value as Partial<Base64ImageAttachment>;
  if (typeof image.data !== "string" || typeof image.mimeType !== "string" || !image.mimeType.startsWith("image/")) {
    return false;
  }
  if (parseOssImageMarker(image.data)) return false;
  const bytes = getBase64DecodedByteLength(image.data);
  return bytes !== null && bytes <= MAX_ATTACHED_IMAGE_BYTES;
}

export function isImageAttachmentWithinLimits(value: unknown): value is Base64ImageAttachment {
  const bytes = getImageAttachmentByteLength(value);
  return bytes !== null && bytes <= MAX_ATTACHED_IMAGE_BYTES;
}

/** Return an API-safe error for prompt, steering, and follow-up image arrays. */
export function validateAgentImages(value: unknown): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value)) return "images must be an array";
  if (value.length > MAX_ATTACHED_IMAGES) {
    return `A message can include at most ${MAX_ATTACHED_IMAGES} images`;
  }
  let totalBytes = 0;
  for (const image of value) {
    if (!image || typeof image !== "object" || (image as { type?: unknown }).type !== "image") {
      return "Each attachment must be an image";
    }
    if (!isImageAttachmentWithinLimits(image)) {
      return `Each image must be a valid image attachment of ${MAX_ATTACHED_IMAGE_BYTES / (1024 * 1024)}MB or smaller`;
    }
    totalBytes += getImageAttachmentByteLength(image) ?? 0;
    if (totalBytes > MAX_TOTAL_ATTACHED_IMAGE_BYTES) {
      return `Images in one message must total ${MAX_TOTAL_ATTACHED_IMAGE_BYTES / (1024 * 1024)}MB or less`;
    }
  }
  return null;
}

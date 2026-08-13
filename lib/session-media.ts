import { isOssImageMarker } from "./oss-image-ref.ts";
import type { AgentMessage } from "./types";

interface RecordValue {
  [key: string]: unknown;
}

export interface Base64ImagePayload {
  data: string;
  mimeType?: string;
  byteLength: number;
}

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodedByteLength(data: string): number {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor(data.length * 3 / 4) - padding);
}

/** Extract either image representation found in pi session files. */
export function getBase64ImagePayload(block: unknown): Base64ImagePayload | null {
  if (!isRecord(block) || block.type !== "image") return null;

  if (typeof block.data === "string" && block.data.length > 0 && !isOssImageMarker(block.data)) {
    return {
      data: block.data,
      mimeType: typeof block.mimeType === "string" ? block.mimeType : undefined,
      byteLength: decodedByteLength(block.data),
    };
  }

  if (
    isRecord(block.source)
    && block.source.type === "base64"
    && typeof block.source.data === "string"
    && block.source.data.length > 0
    && !isOssImageMarker(block.source.data)
  ) {
    return {
      data: block.source.data,
      mimeType: typeof block.source.media_type === "string" ? block.source.media_type : undefined,
      byteLength: decodedByteLength(block.source.data),
    };
  }

  return null;
}

function deferImageBlock(block: unknown): unknown {
  const payload = getBase64ImagePayload(block);
  if (!payload || !isRecord(block)) return block;

  if (isRecord(block.source) && block.source.type === "base64") {
    return {
      ...block,
      source: {
        type: "base64",
        ...(payload.mimeType ? { media_type: payload.mimeType } : {}),
      },
      deferred: true,
      byteLength: payload.byteLength,
    };
  }

  return {
    ...block,
    data: undefined,
    deferred: true,
    byteLength: payload.byteLength,
  };
}

/** Remove large inline image payloads while retaining enough metadata for a lazy UI fetch. */
export function deferBase64ImagesInMessage(message: AgentMessage): AgentMessage {
  if (message.role === "bashExecution") return message;

  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return message;

  return {
    ...message,
    content: content.map(deferImageBlock),
  } as AgentMessage;
}

import OSS from "ali-oss";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  parseOssImageMarker,
  type OssImageReference,
} from "./oss-image-ref.ts";

const DEFAULT_BUCKET = "pi-web-attachments-vcing";
const DEFAULT_REGION = "cn-hangzhou";
const DEFAULT_PREFIX = "pi-web/attachments";
const UPLOAD_URL_TTL_SECONDS = 10 * 60;
const DOWNLOAD_URL_TTL_SECONDS = 30 * 60;

interface OssStorageConfig {
  bucket: string;
  region: string;
  prefix: string;
  accessKeyId: string;
  accessKeySecret: string;
}

let cachedConfig: OssStorageConfig | null = null;
let cachedClient: OSS | null = null;

function readPersonalAccessFile(): { accessKeyId?: string; accessKeySecret?: string } {
  const filePath = process.env.PI_WEB_OSS_ACCESS_FILE
    || join(homedir(), ".ssh", "aliyun-personal.access");
  try {
    const values: Record<string, string> = {};
    for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
      const separator = line.indexOf(":");
      if (separator <= 0) continue;
      values[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
    }
    return {
      accessKeyId: values.accessKeyId,
      accessKeySecret: values.accessKeySecret,
    };
  } catch {
    return {};
  }
}

function normalizedPrefix(value: string): string {
  return value.replace(/^\/+|\/+$/g, "");
}

export function getOssStorageConfig(): OssStorageConfig {
  if (cachedConfig) return cachedConfig;
  const fromFile = readPersonalAccessFile();
  const accessKeyId = process.env.PI_WEB_OSS_ACCESS_KEY_ID || fromFile.accessKeyId;
  const accessKeySecret = process.env.PI_WEB_OSS_ACCESS_KEY_SECRET || fromFile.accessKeySecret;
  if (!accessKeyId || !accessKeySecret) {
    throw new Error("Private OSS credentials are not configured for Pi Web");
  }

  cachedConfig = {
    bucket: process.env.PI_WEB_OSS_BUCKET || DEFAULT_BUCKET,
    region: process.env.PI_WEB_OSS_REGION || DEFAULT_REGION,
    prefix: normalizedPrefix(process.env.PI_WEB_OSS_PREFIX || DEFAULT_PREFIX),
    accessKeyId,
    accessKeySecret,
  };
  return cachedConfig;
}

function getOssClient(): OSS {
  if (cachedClient) return cachedClient;
  const config = getOssStorageConfig();
  cachedClient = new OSS({
    accessKeyId: config.accessKeyId,
    accessKeySecret: config.accessKeySecret,
    bucket: config.bucket,
    region: config.region.startsWith("oss-") ? config.region : `oss-${config.region}`,
    authorizationV4: true,
    secure: true,
    timeout: 30_000,
  });
  return cachedClient;
}

function extensionForMimeType(mimeType: string): string {
  switch (mimeType.toLowerCase()) {
    case "image/jpeg": return "jpg";
    case "image/png": return "png";
    case "image/webp": return "webp";
    case "image/gif": return "gif";
    default: return "img";
  }
}

export function createOssImageObjectKey(mimeType: string, now = new Date()): string {
  const config = getOssStorageConfig();
  const day = now.toISOString().slice(0, 10).replaceAll("-", "/");
  return `${config.prefix}/${day}/${randomUUID()}.${extensionForMimeType(mimeType)}`;
}

export function isManagedOssObjectKey(key: string): boolean {
  const { prefix } = getOssStorageConfig();
  return key.startsWith(`${prefix}/`) && !key.includes("..") && !key.includes("\\");
}

export async function createOssUploadUrl(key: string, mimeType: string): Promise<string> {
  if (!isManagedOssObjectKey(key)) throw new Error("Invalid OSS attachment key");
  return getOssClient().signatureUrlV4(
    "PUT",
    UPLOAD_URL_TTL_SECONDS,
    { headers: { "Content-Type": mimeType } },
    key,
    ["Content-Type"],
  );
}

/** Persist a server-generated image (for example a read tool result) directly to OSS. */
export async function uploadOssImageObject(
  data: Buffer,
  mimeType: string,
  name?: string,
): Promise<OssImageReference> {
  if (!mimeType.startsWith("image/")) throw new Error("Invalid OSS image type");
  if (data.length <= 0 || !Number.isSafeInteger(data.length)) throw new Error("Invalid OSS image size");

  const key = createOssImageObjectKey(mimeType);
  await getOssClient().put(key, data, {
    headers: { "Content-Type": mimeType },
  });
  return {
    key,
    mimeType,
    size: data.length,
    ...(name ? { name: name.slice(0, 255) } : {}),
  };
}

export async function createOssDownloadUrl(reference: OssImageReference): Promise<string> {
  if (!isManagedOssObjectKey(reference.key)) throw new Error("Invalid OSS attachment key");
  return getOssClient().signatureUrlV4(
    "GET",
    DOWNLOAD_URL_TTL_SECONDS,
    undefined,
    reference.key,
  );
}

export async function verifyOssImageAttachments(value: unknown): Promise<void> {
  if (!Array.isArray(value)) return;
  const references = value
    .map((image) => image && typeof image === "object"
      ? parseOssImageMarker((image as { data?: unknown }).data)
      : null)
    .filter((reference): reference is OssImageReference => reference !== null);
  await Promise.all(references.map(verifyOssImageObject));
}

export async function verifyOssImageObject(reference: OssImageReference): Promise<void> {
  if (!isManagedOssObjectKey(reference.key)) throw new Error("Invalid OSS attachment key");
  const result = await getOssClient().head(reference.key);
  const headers = result.res.headers as Record<string, string | number | undefined>;
  const contentLength = Number(headers["content-length"] ?? headers["Content-Length"]);
  const contentType = String(headers["content-type"] ?? headers["Content-Type"] ?? "")
    .split(";", 1)[0]
    .trim()
    .toLowerCase();

  if (!Number.isFinite(contentLength) || contentLength !== reference.size) {
    throw new Error("OSS attachment size does not match the completed upload");
  }
  if (contentType && contentType !== reference.mimeType.toLowerCase()) {
    throw new Error("OSS attachment type does not match the completed upload");
  }
}

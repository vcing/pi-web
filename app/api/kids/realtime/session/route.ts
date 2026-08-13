import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_SDP_LENGTH = 200_000;
const DEFAULT_MODEL = "qwen3.5-omni-plus-realtime";
const ALLOWED_REGIONS = new Set(["cn-beijing", "ap-southeast-1"]);

function readOptionalFile(filePath: string): string | null {
  try {
    const value = readFileSync(filePath, "utf8").trim();
    return value || null;
  } catch {
    return null;
  }
}

function configuredValue(envName: string, defaultFileName: string): string | null {
  const fromEnvironment = process.env[envName]?.trim();
  if (fromEnvironment) return fromEnvironment;
  return readOptionalFile(join(homedir(), ".ssh", defaultFileName));
}

function isSafeWorkspaceId(value: string): boolean {
  return value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value);
}

function safeUpstreamDetails(value: string): string {
  return value
    .replace(/sk-[A-Za-z0-9._-]+/g, "sk-***")
    .replace(/Bearer\s+\S+/gi, "Bearer ***")
    .trim()
    .slice(0, 800);
}

function jsonError(error: string, status: number, details?: string) {
  return NextResponse.json(
    { error, ...(details ? { details } : {}) },
    {
      status,
      headers: { "Cache-Control": "no-store" },
    },
  );
}

export async function POST(request: Request) {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/sdp") {
    return jsonError("Content-Type 必须是 application/sdp", 415);
  }

  const offer = await request.text();
  if (!offer || offer.length > MAX_SDP_LENGTH || !offer.includes("m=audio")) {
    return jsonError("无效的 WebRTC Offer SDP", 400);
  }

  const apiKey = configuredValue("QWEN_API_KEY", "qwen.key");
  if (!apiKey) {
    return jsonError("服务端未配置 Qwen API Key", 503);
  }

  const workspaceId = configuredValue("QWEN_WORKSPACE_ID", "qwen.workspace");
  if (!workspaceId || !isSafeWorkspaceId(workspaceId)) {
    return jsonError("服务端未配置有效的 Qwen Workspace ID", 503);
  }

  const region = process.env.QWEN_REALTIME_REGION?.trim() || "cn-beijing";
  if (!ALLOWED_REGIONS.has(region)) {
    return jsonError("服务端 Qwen 地域配置无效", 500);
  }

  const model = process.env.QWEN_REALTIME_MODEL?.trim() || DEFAULT_MODEL;
  if (!/^qwen(?:3(?:\.5)?|2\.5)-omni-(?:plus|flash)-realtime$/.test(model)) {
    return jsonError("服务端 Qwen 实时模型配置无效", 500);
  }

  const endpoint = `https://${workspaceId}.${region}.maas.aliyuncs.com/api/v1/webrtc/realtime?model=${encodeURIComponent(model)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);

  let upstream: Response;
  try {
    upstream = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/sdp",
      },
      body: offer,
      cache: "no-store",
      signal: controller.signal,
    });
  } catch (error) {
    const message = error instanceof Error && error.name === "AbortError"
      ? "Qwen SDP 建连超时"
      : "无法连接 Qwen 实时服务";
    return jsonError(message, 502);
  } finally {
    clearTimeout(timeout);
  }

  const responseBody = await upstream.text();
  if (!upstream.ok) {
    const details = safeUpstreamDetails(responseBody);
    console.error(`[qwen-realtime] SDP exchange failed: HTTP ${upstream.status}${details ? ` ${details}` : ""}`);
    return jsonError(`Qwen SDP 建连失败（HTTP ${upstream.status}）`, 502, details || undefined);
  }

  if (!responseBody.startsWith("v=")) {
    console.error("[qwen-realtime] Qwen returned an invalid Answer SDP");
    return jsonError("Qwen 返回了无效的 Answer SDP", 502);
  }

  return new NextResponse(responseBody, {
    status: 200,
    headers: {
      "Content-Type": "application/sdp",
      "Cache-Control": "no-store",
    },
  });
}

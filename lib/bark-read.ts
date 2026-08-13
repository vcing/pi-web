import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

interface BarkDevice {
  server: string;
  deviceKey: string;
  enabled?: boolean;
}

interface BarkConfig {
  devices?: BarkDevice[];
  server?: string;
  deviceKey?: string;
  enabled?: boolean;
}

interface BarkAssignment {
  iconId?: string;
  lastNotifiedAt?: string;
}

interface BarkNotifyState {
  sessions?: Record<string, BarkAssignment>;
}

interface SessionViewState {
  lastSeenAt: string;
  lastClearedNotificationAt?: string;
}

interface PiWebViewState {
  version: 1;
  sessions: Record<string, SessionViewState>;
}

export interface MarkSessionViewedResult {
  notificationDeleted: boolean;
  notificationsDeleted: number;
}

const STATE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
let mutationQueue: Promise<unknown> = Promise.resolve();

export function getBarkDevices(config: BarkConfig): BarkDevice[] {
  const candidates: unknown[] = Array.isArray(config.devices) ? config.devices : [config];
  const devices: BarkDevice[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const value = candidate as Partial<BarkDevice>;
    if (value.enabled === false || typeof value.server !== "string" || typeof value.deviceKey !== "string") continue;
    const server = value.server.trim().replace(/\/+$/, "");
    const deviceKey = value.deviceKey.trim();
    if (!server || !deviceKey) continue;
    try {
      const url = new URL(server);
      if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    } catch {
      continue;
    }
    const identity = `${server}\n${deviceKey}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    devices.push({ server, deviceKey });
  }

  return devices;
}

function barkDeviceHost(device: BarkDevice): string {
  try {
    return new URL(device.server).host;
  } catch {
    return "invalid server";
  }
}

function paths() {
  const agentDir = getAgentDir();
  const stateDir = join(agentDir, "state");
  return {
    stateDir,
    viewState: join(stateDir, "pi-web-view-state.json"),
    barkState: join(stateDir, "bark-notify.json"),
    barkConfig: join(agentDir, "secrets", "bark.json"),
  };
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

async function writeJsonSecure(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, path);
}

function pruneState(state: PiWebViewState, now: number): void {
  for (const [sessionId, entry] of Object.entries(state.sessions)) {
    const seenAt = Date.parse(entry.lastSeenAt);
    if (!Number.isFinite(seenAt) || now - seenAt > STATE_RETENTION_MS) {
      delete state.sessions[sessionId];
    }
  }
}

async function deleteBarkNotification(device: BarkDevice, notificationId: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${device.server}/${encodeURIComponent(device.deviceKey)}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": "pi-web-bark-read/1.0",
      },
      body: JSON.stringify({ id: notificationId, delete: "1" }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Error(`Bark delete request failed for ${barkDeviceHost(device)}`);
  }

  let result: { code?: number; message?: string } | null = null;
  try {
    result = await response.json() as { code?: number; message?: string };
  } catch {
    // HTTP status below still catches non-JSON failures.
  }
  if (!response.ok || (result?.code !== undefined && result.code !== 200)) {
    throw new Error(`Bark delete failed for ${barkDeviceHost(device)} (${response.status}${result?.message ? `: ${result.message}` : ""})`);
  }
}

async function deleteBarkNotifications(devices: BarkDevice[], notificationId: string): Promise<number> {
  const results = await Promise.allSettled(
    devices.map((device) => deleteBarkNotification(device, notificationId)),
  );
  const failures = results.flatMap((result, index) =>
    result.status === "rejected"
      ? [`${index + 1}:${result.reason instanceof Error ? result.reason.message : "unknown error"}`]
      : [],
  );
  if (failures.length > 0) {
    throw new Error(`Bark delete failed on ${failures.length}/${devices.length} device(s): ${failures.join("; ")}`);
  }
  return devices.length;
}

async function markSessionViewedInternal(sessionId: string): Promise<MarkSessionViewedResult> {
  const { stateDir, viewState: viewStatePath, barkState: barkStatePath, barkConfig: barkConfigPath } = paths();
  await mkdir(stateDir, { recursive: true, mode: 0o700 });

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const state = await readJson<PiWebViewState>(viewStatePath) ?? { version: 1, sessions: {} };
  if (state.version !== 1 || !state.sessions || typeof state.sessions !== "object") {
    state.version = 1;
    state.sessions = {};
  }
  pruneState(state, now);

  const entry = state.sessions[sessionId] ?? { lastSeenAt: nowIso };
  entry.lastSeenAt = nowIso;
  state.sessions[sessionId] = entry;
  // Persist the heartbeat before network I/O so the pi extension can suppress a push immediately.
  await writeJsonSecure(viewStatePath, state);

  const [config, barkState] = await Promise.all([
    readJson<BarkConfig>(barkConfigPath),
    readJson<BarkNotifyState>(barkStatePath),
  ]);
  const assignment = barkState?.sessions?.[sessionId];
  const notifiedAt = assignment?.lastNotifiedAt;
  const notificationId = assignment?.iconId ? `pi-${assignment.iconId}` : null;
  const devices = config ? getBarkDevices(config) : [];

  if (
    !config
    || devices.length === 0
    || config.enabled === false
    || !notificationId
    || !notifiedAt
    || Date.parse(notifiedAt) <= Date.parse(entry.lastClearedNotificationAt ?? "")
  ) {
    return { notificationDeleted: false, notificationsDeleted: 0 };
  }

  const notificationsDeleted = await deleteBarkNotifications(devices, notificationId);
  entry.lastClearedNotificationAt = notifiedAt;
  await writeJsonSecure(viewStatePath, state);
  return { notificationDeleted: true, notificationsDeleted };
}

/** Serialize heartbeat state mutations inside the pi-web server process. */
export function markSessionViewed(sessionId: string): Promise<MarkSessionViewedResult> {
  const operation = mutationQueue.then(
    () => markSessionViewedInternal(sessionId),
    () => markSessionViewedInternal(sessionId),
  );
  mutationQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

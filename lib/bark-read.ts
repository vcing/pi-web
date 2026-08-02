import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

interface BarkConfig {
  server: string;
  deviceKey: string;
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
}

const STATE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
let mutationQueue: Promise<unknown> = Promise.resolve();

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

async function deleteBarkNotification(config: BarkConfig, notificationId: string): Promise<void> {
  const response = await fetch(`${config.server.replace(/\/$/, "")}/${encodeURIComponent(config.deviceKey)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "User-Agent": "pi-web-bark-read/1.0",
    },
    body: JSON.stringify({ id: notificationId, delete: "1" }),
    signal: AbortSignal.timeout(10_000),
  });

  let result: { code?: number; message?: string } | null = null;
  try {
    result = await response.json() as { code?: number; message?: string };
  } catch {
    // HTTP status below still catches non-JSON failures.
  }
  if (!response.ok || (result?.code !== undefined && result.code !== 200)) {
    throw new Error(`Bark delete failed (${response.status}${result?.message ? `: ${result.message}` : ""})`);
  }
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

  if (
    !config?.server
    || !config.deviceKey
    || config.enabled === false
    || !notificationId
    || !notifiedAt
    || Date.parse(notifiedAt) <= Date.parse(entry.lastClearedNotificationAt ?? "")
  ) {
    return { notificationDeleted: false };
  }

  await deleteBarkNotification(config, notificationId);
  entry.lastClearedNotificationAt = notifiedAt;
  await writeJsonSecure(viewStatePath, state);
  return { notificationDeleted: true };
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

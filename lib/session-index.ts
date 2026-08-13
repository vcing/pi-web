import { createReadStream } from "node:fs";
import type { Stats } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { join, normalize as normalizePath } from "node:path";

const PROBE_BYTES = 4 * 1024;

export interface IndexedSessionInfo {
  path: string;
  id: string;
  cwd: string;
  name?: string;
  parentSessionPath?: string;
  created: Date;
  modified: Date;
  messageCount: number;
  firstMessage: string;
}

interface IndexedSessionHeader {
  id: string;
  timestamp: string;
  cwd: string;
  parentSessionPath?: string;
}

interface SessionMetadataState {
  header?: IndexedSessionHeader;
  invalid: boolean;
  name?: string;
  messageCount: number;
  firstMessage: string;
  lastActivityTime?: number;
}

interface SessionIndexRecord {
  state: SessionMetadataState;
  info: IndexedSessionInfo | null;
  size: number;
  mtimeMs: number;
  dev: number;
  ino: number;
  scanOffset: number;
  prefixProbe: Buffer;
  tailProbe: Buffer;
}

export interface SessionFileScanEvent {
  path: string;
  mode: "full" | "append";
  start: number;
  end: number;
}

interface IncrementalSessionIndexOptions {
  onFileScan?: (event: SessionFileScanEvent) => void;
}

function freshState(): SessionMetadataState {
  return {
    invalid: false,
    messageCount: 0,
    firstMessage: "",
  };
}

function cloneState(state: SessionMetadataState): SessionMetadataState {
  return {
    ...state,
    header: state.header ? { ...state.header } : undefined,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .map((block) => {
      const record = asRecord(block);
      return record?.type === "text" && typeof record.text === "string"
        ? record.text
        : "";
    })
    .filter(Boolean)
    .join(" ");
}

function applySessionLine(state: SessionMetadataState, line: Buffer): void {
  if (state.invalid || line.length === 0) return;

  let entry: Record<string, unknown> | null;
  try {
    entry = asRecord(JSON.parse(line.toString("utf8")));
  } catch {
    return;
  }
  if (!entry) return;

  if (!state.header) {
    if (entry.type !== "session") {
      state.invalid = true;
      return;
    }
    if (typeof entry.id !== "string" || typeof entry.timestamp !== "string") {
      state.invalid = true;
      return;
    }
    state.header = {
      id: entry.id,
      timestamp: entry.timestamp,
      cwd: typeof entry.cwd === "string" ? entry.cwd : "",
      parentSessionPath: typeof entry.parentSession === "string"
        ? entry.parentSession
        : undefined,
    };
    return;
  }

  if (entry.type === "session_info") {
    state.name = typeof entry.name === "string"
      ? entry.name.trim() || undefined
      : undefined;
    return;
  }

  if (entry.type !== "message") return;
  state.messageCount += 1;

  const message = asRecord(entry.message);
  if (!message || typeof message.role !== "string" || !("content" in message)) return;
  if (message.role !== "user" && message.role !== "assistant") return;

  const messageTimestamp = typeof message.timestamp === "number"
    ? message.timestamp
    : typeof entry.timestamp === "string"
      ? Date.parse(entry.timestamp)
      : Number.NaN;
  if (!Number.isNaN(messageTimestamp)) {
    state.lastActivityTime = Math.max(state.lastActivityTime ?? 0, messageTimestamp);
  }

  if (!state.firstMessage && message.role === "user") {
    state.firstMessage = extractTextContent(message.content);
  }
}

async function scanCompleteLines(
  filePath: string,
  start: number,
  end: number,
  state: SessionMetadataState,
): Promise<number> {
  if (end <= start) return start;

  const stream = createReadStream(filePath, { start, end: end - 1 });
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let committedOffset = start;

  for await (const value of stream) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    let position = 0;

    while (position < chunk.length) {
      const newline = chunk.indexOf(0x0a, position);
      if (newline === -1) {
        const remainder = chunk.subarray(position);
        if (remainder.length > 0) {
          pending.push(remainder);
          pendingBytes += remainder.length;
        }
        break;
      }

      const segment = chunk.subarray(position, newline);
      let line: Buffer;
      if (pendingBytes === 0) {
        line = segment;
      } else {
        line = Buffer.concat([...pending, segment], pendingBytes + segment.length);
      }
      applySessionLine(state, line);
      committedOffset += line.length + 1;
      pending = [];
      pendingBytes = 0;
      position = newline + 1;
    }
  }

  // Session writes append one complete JSON object plus a newline. Do not
  // commit a trailing partial line observed while another process is writing;
  // the next scan resumes from its beginning.
  return committedOffset;
}

function buildInfo(
  filePath: string,
  state: SessionMetadataState,
  stats: Stats,
): IndexedSessionInfo | null {
  const header = state.header;
  if (!header || state.invalid) return null;

  const headerTime = Date.parse(header.timestamp);
  const modified = typeof state.lastActivityTime === "number" && state.lastActivityTime > 0
    ? new Date(state.lastActivityTime)
    : !Number.isNaN(headerTime)
      ? new Date(headerTime)
      : stats.mtime;

  return {
    path: filePath,
    id: header.id,
    cwd: header.cwd,
    name: state.name,
    parentSessionPath: header.parentSessionPath,
    created: new Date(header.timestamp),
    modified,
    messageCount: state.messageCount,
    firstMessage: state.firstMessage || "(no messages)",
  };
}

async function readRange(filePath: string, start: number, length: number): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function readProbes(
  filePath: string,
  scanOffset: number,
): Promise<{ prefixProbe: Buffer; tailProbe: Buffer }> {
  if (scanOffset <= 0) {
    return { prefixProbe: Buffer.alloc(0), tailProbe: Buffer.alloc(0) };
  }

  const prefixLength = Math.min(PROBE_BYTES, scanOffset);
  const tailStart = Math.max(0, scanOffset - PROBE_BYTES);
  const tailLength = scanOffset - tailStart;
  const [prefixProbe, tailProbe] = await Promise.all([
    readRange(filePath, 0, prefixLength),
    readRange(filePath, tailStart, tailLength),
  ]);
  return { prefixProbe, tailProbe };
}

async function isAppendOnlyChange(
  filePath: string,
  stats: Stats,
  previous: SessionIndexRecord,
): Promise<boolean> {
  if (
    stats.size <= previous.size
    || previous.scanOffset <= 0
    || Number(stats.dev) !== previous.dev
    || Number(stats.ino) !== previous.ino
  ) {
    return false;
  }

  try {
    const current = await readProbes(filePath, previous.scanOffset);
    return current.prefixProbe.equals(previous.prefixProbe)
      && current.tailProbe.equals(previous.tailProbe);
  } catch {
    return false;
  }
}

async function discoverSessionFiles(rootDir: string): Promise<Array<{ path: string; stats: Stats }>> {
  let projectDirs;
  try {
    projectDirs = (await readdir(rootDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(rootDir, entry.name));
  } catch {
    return [];
  }

  const nestedFiles = await Promise.all(projectDirs.map(async (dir) => {
    try {
      return (await readdir(dir, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
        .map((entry) => join(dir, entry.name));
    } catch {
      return [];
    }
  }));

  const paths = nestedFiles.flat();
  const discovered = await Promise.all(paths.map(async (filePath) => {
    try {
      return { path: normalizePath(filePath), stats: await stat(filePath) };
    } catch {
      return null;
    }
  }));
  return discovered.filter((value): value is { path: string; stats: Stats } => value !== null);
}

/**
 * Maintains lightweight metadata for session files. The first read scans every
 * JSONL once; later reads stat all files and parse only bytes appended to files
 * that changed. Prefix/tail probes detect truncation and common full rewrites.
 */
export class IncrementalSessionIndex {
  readonly rootDir: string;
  private readonly records = new Map<string, SessionIndexRecord>();
  private readonly onFileScan?: (event: SessionFileScanEvent) => void;
  private scanQueue: Promise<void> = Promise.resolve();

  constructor(rootDir: string, options: IncrementalSessionIndexOptions = {}) {
    this.rootDir = normalizePath(rootDir);
    this.onFileScan = options.onFileScan;
  }

  listAll(): Promise<IndexedSessionInfo[]> {
    const result = this.scanQueue.then(
      () => this.scan(),
      () => this.scan(),
    );
    this.scanQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async scan(): Promise<IndexedSessionInfo[]> {
    const files = await discoverSessionFiles(this.rootDir);
    const seen = new Set(files.map((file) => file.path));
    const infos: IndexedSessionInfo[] = [];

    for (const { path: filePath, stats } of files) {
      const previous = this.records.get(filePath);
      if (
        previous
        && previous.size === stats.size
        && previous.mtimeMs === stats.mtimeMs
        && previous.dev === Number(stats.dev)
        && previous.ino === Number(stats.ino)
      ) {
        if (previous.info) infos.push(previous.info);
        continue;
      }

      try {
        const appendOnly = previous
          ? await isAppendOnlyChange(filePath, stats, previous)
          : false;
        const start = appendOnly ? previous!.scanOffset : 0;
        const state = appendOnly ? cloneState(previous!.state) : freshState();
        this.onFileScan?.({
          path: filePath,
          mode: appendOnly ? "append" : "full",
          start,
          end: stats.size,
        });
        const scanOffset = await scanCompleteLines(filePath, start, stats.size, state);
        const probes = await readProbes(filePath, scanOffset);
        const record: SessionIndexRecord = {
          state,
          info: buildInfo(filePath, state, stats),
          size: stats.size,
          mtimeMs: stats.mtimeMs,
          dev: Number(stats.dev),
          ino: Number(stats.ino),
          scanOffset,
          ...probes,
        };
        this.records.set(filePath, record);
        if (record.info) infos.push(record.info);
      } catch {
        // Keep the last known metadata through a transient read/stat race.
        if (previous?.info) infos.push(previous.info);
      }
    }

    for (const filePath of this.records.keys()) {
      if (!seen.has(filePath)) this.records.delete(filePath);
    }

    infos.sort((a, b) => b.modified.getTime() - a.modified.getTime());
    return infos;
  }
}

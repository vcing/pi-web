"use client";

import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { AgentMessage, ToolResultMessage } from "@/lib/types";
import { MessageView } from "./MessageView";

interface ProcessResponse {
  messages: AgentMessage[];
  entryIds: string[];
}

interface Props {
  sessionId: string;
  anchorEntryId: string;
  leafId: string | null;
  modelNames: Record<string, string>;
  cwd?: string;
  onOpenFile?: (filePath: string) => void;
}

const MAX_PROCESS_CACHE_ENTRIES = 50;
const processCache = new Map<string, Promise<ProcessResponse>>();

function loadProcess(sessionId: string, anchorEntryId: string, leafId: string | null): Promise<ProcessResponse> {
  const key = `${sessionId}:${leafId ?? "active"}:${anchorEntryId}`;
  const cached = processCache.get(key);
  if (cached) {
    processCache.delete(key);
    processCache.set(key, cached);
    return cached;
  }

  const params = new URLSearchParams({ anchorEntryId });
  if (leafId) params.set("leafId", leafId);
  const request = fetch(`/api/sessions/${encodeURIComponent(sessionId)}/turn?${params}`)
    .then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json() as Promise<ProcessResponse>;
    })
    .catch((error) => {
      processCache.delete(key);
      throw error;
    });

  processCache.set(key, request);
  if (processCache.size > MAX_PROCESS_CACHE_ENTRIES) {
    const oldestKey = processCache.keys().next().value;
    if (oldestKey) processCache.delete(oldestKey);
  }
  return request;
}

export function DeferredProcessDetails({
  sessionId,
  anchorEntryId,
  leafId,
  modelNames,
  cwd,
  onOpenFile,
}: Props) {
  const { t } = useI18n();
  const [data, setData] = useState<ProcessResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    void loadProcess(sessionId, anchorEntryId, leafId)
      .then((response) => {
        if (!cancelled) setData(response);
      })
      .catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => { cancelled = true; };
  }, [sessionId, anchorEntryId, leafId]);

  const toolResults = useMemo(() => {
    const map = new Map<string, ToolResultMessage>();
    for (const message of data?.messages ?? []) {
      if (message.role === "toolResult") map.set(message.toolCallId, message);
    }
    return map;
  }, [data]);

  if (error) {
    return <div style={{ padding: "6px 0", color: "#dc2626", fontSize: 12 }}>{error}</div>;
  }
  if (!data) {
    return <div style={{ padding: "6px 0", color: "var(--text-muted)", fontSize: 12 }}>{t("i18n.loading")}</div>;
  }

  return (
    <>
      {data.messages.map((message, index) => (
        <MessageView
          key={`${data.entryIds[index] ?? "process"}-${index}`}
          message={message}
          toolResults={toolResults}
          modelNames={modelNames}
          cwd={cwd}
          onOpenFile={onOpenFile}
          sessionId={sessionId}
          entryId={data.entryIds[index]}
          showTimestamp={false}
        />
      ))}
    </>
  );
}

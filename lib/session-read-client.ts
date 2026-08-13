export async function markSessionViewed(sessionId: string, signal?: AbortSignal): Promise<void> {
  try {
    await fetch("/api/bark/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId }),
      cache: "no-store",
      keepalive: true,
      signal,
    });
  } catch {
    // Read receipts are best-effort and must never interrupt the chat UI.
  }
}

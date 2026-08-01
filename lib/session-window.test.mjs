import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  buildDeferredProcessPayload,
  DEFERRED_PROCESS_CUSTOM_TYPE,
  isDeferredProcessMessage,
  windowSessionContext,
} = await jiti.import("./session-window.ts");

function user(text) {
  return { role: "user", content: text };
}

function assistant(content, usage) {
  return {
    role: "assistant",
    provider: "test",
    model: "test-model",
    content,
    ...(usage ? { usage } : {}),
  };
}

function toolResult(id, text) {
  return {
    role: "toolResult",
    toolCallId: id,
    content: [{ type: "text", text }],
  };
}

function context(messages) {
  return {
    messages,
    entryIds: messages.map((_, index) => `e${index}`),
    thinkingLevel: "high",
    model: { provider: "test", modelId: "test-model" },
  };
}

test("returns the latest complete turns and pages backward without overlap", () => {
  const full = context([
    user("u1"), assistant([{ type: "text", text: "a1" }]),
    user("u2"), assistant([{ type: "text", text: "a2" }]),
    user("u3"), assistant([{ type: "text", text: "a3" }]),
    user("u4"), assistant([{ type: "text", text: "a4" }]),
  ]);

  const latest = windowSessionContext(full, { turnLimit: 2 });
  assert.deepEqual(latest.messages.map((message) => message.content), ["u3", [{ type: "text", text: "a3" }], "u4", [{ type: "text", text: "a4" }]]);
  assert.deepEqual(latest.entryIds, ["e4", "e5", "e6", "e7"]);
  assert.equal(latest.page.hasMore, true);
  assert.equal(latest.page.beforeEntryId, "e4");
  assert.equal(latest.page.remainingMessages, 4);
  assert.equal(latest.page.totalTurns, 4);

  const previous = windowSessionContext(full, {
    turnLimit: 2,
    beforeEntryId: latest.page.beforeEntryId,
  });
  assert.deepEqual(previous.entryIds, ["e0", "e1", "e2", "e3"]);
  assert.equal(previous.page.hasMore, false);
  assert.equal(previous.page.remainingMessages, 0);
});

test("keeps user and final answer while deferring tool process details", () => {
  const full = context([
    user("inspect"),
    assistant([
      { type: "thinking", thinking: "reasoning" },
      { type: "toolCall", toolCallId: "call-1", toolName: "read", input: { path: "a.ts" } },
    ]),
    toolResult("call-1", "file contents"),
    assistant([
      { type: "thinking", thinking: "final reasoning" },
      { type: "text", text: "done" },
    ]),
  ]);

  const page = windowSessionContext(full, { turnLimit: 5, deferProcess: true });
  assert.equal(page.messages.length, 3);
  assert.equal(page.messages[0].role, "user");
  assert.equal(page.messages[1].customType, DEFERRED_PROCESS_CUSTOM_TYPE);
  assert.equal(isDeferredProcessMessage(page.messages[1]), true);
  assert.deepEqual(page.messages[1].details, {
    kind: "deferred-process",
    anchorEntryId: "e0",
    messageCount: 2,
    toolCallCount: 1,
  });
  assert.deepEqual(page.messages[2].content, [{ type: "text", text: "done" }]);
  assert.deepEqual(page.entryIds, ["e0", "deferred:e0", "e3"]);

  const process = buildDeferredProcessPayload(full, "e0");
  assert.deepEqual(process.entryIds, ["e1", "e2", "e3"]);
  assert.equal(process.messages[0].role, "assistant");
  assert.equal(process.messages[1].role, "toolResult");
  assert.deepEqual(process.messages[2].content, [{ type: "thinking", thinking: "final reasoning" }]);
});

test("uses full context for aggregate stats even when the response is windowed", () => {
  const usage = {
    input: 100,
    output: 20,
    cacheRead: 30,
    cacheWrite: 4,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
  };
  const full = context([
    user("one"),
    assistant([
      { type: "toolCall", toolCallId: "c1", toolName: "read", input: {} },
    ], usage),
    toolResult("c1", "ok"),
    assistant([{ type: "text", text: "answer" }]),
    user("two"),
    assistant([{ type: "text", text: "answer two" }]),
  ]);

  const page = windowSessionContext(full, { turnLimit: 1, deferProcess: true });
  assert.deepEqual(page.page.aggregate, {
    userMessages: 2,
    assistantMessages: 3,
    toolCalls: 1,
    toolResults: 1,
    totalMessages: 6,
    tokens: {
      input: 100,
      output: 20,
      cacheRead: 30,
      cacheWrite: 4,
      total: 154,
    },
    cost: 0.25,
  });
  assert.equal(page.messages[0].content, "two");
});

test("treats a compaction summary as a turn boundary", () => {
  const full = context([
    {
      role: "custom",
      customType: "compaction",
      content: "summary",
      display: true,
    },
    assistant([{ type: "text", text: "after summary" }]),
    user("latest"),
    assistant([{ type: "text", text: "latest answer" }]),
  ]);

  const page = windowSessionContext(full, { turnLimit: 1 });
  assert.deepEqual(page.entryIds, ["e2", "e3"]);
  assert.equal(page.page.hasMore, true);
});

test("preserves a pending user-only turn", () => {
  const full = context([user("old"), assistant([{ type: "text", text: "done" }]), user("pending")]);
  const page = windowSessionContext(full, { turnLimit: 1, deferProcess: true });
  assert.deepEqual(page.messages, [user("pending")]);
  assert.deepEqual(page.entryIds, ["e2"]);
});

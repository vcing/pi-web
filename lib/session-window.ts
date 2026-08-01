import {
  getAssistantErrorMessage,
  getDisplayableAssistantBlocks,
  splitFinalAssistantBlocks,
} from "./message-display";
import type {
  AgentMessage,
  AssistantContentBlock,
  AssistantMessage,
  CustomMessage,
  DeferredProcessDescriptor,
  SessionAggregate,
  SessionContext,
  SessionHistoryPage,
} from "./types";

export const DEFAULT_SESSION_TURN_LIMIT = 5;
export const MAX_SESSION_TURN_LIMIT = 20;
export const DEFERRED_PROCESS_CUSTOM_TYPE = "pi-web.deferred-process";

interface TurnRange {
  start: number;
  end: number;
}

export interface WindowSessionContextOptions {
  turnLimit?: number;
  beforeEntryId?: string;
  deferProcess?: boolean;
}

export interface DeferredProcessPayload {
  messages: AgentMessage[];
  entryIds: string[];
}

export function isTurnAnchor(message: AgentMessage): boolean {
  return message.role === "user"
    || (message.role === "custom" && (message as CustomMessage).customType === "compaction");
}

export function isDeferredProcessMessage(message: AgentMessage): message is CustomMessage & { details: DeferredProcessDescriptor } {
  if (message.role !== "custom" || message.customType !== DEFERRED_PROCESS_CUSTOM_TYPE) return false;
  const details = message.details;
  return Boolean(
    details
    && typeof details === "object"
    && (details as DeferredProcessDescriptor).kind === "deferred-process"
    && typeof (details as DeferredProcessDescriptor).anchorEntryId === "string",
  );
}

function getTurnRanges(messages: AgentMessage[]): TurnRange[] {
  if (messages.length === 0) return [];

  const starts: number[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    if (isTurnAnchor(messages[index])) starts.push(index);
  }
  // Preserve malformed/legacy prefixes that have no user anchor instead of
  // silently dropping them. Normal pi contexts start with a user or compaction.
  if (starts.length === 0 || starts[0] !== 0) starts.unshift(0);

  return starts.map((start, index) => ({
    start,
    end: starts[index + 1] ?? messages.length,
  }));
}

function hasFinalAssistantAnswer(message: AgentMessage): boolean {
  if (message.role !== "assistant") return false;
  const { answerBlocks } = splitFinalAssistantBlocks(message as AssistantMessage);
  return answerBlocks.some((block) => (
    block.type === "image" || (block.type === "text" && block.text.trim().length > 0)
  ));
}

function findFinalAssistantIndex(messages: AgentMessage[], range: TurnRange): number {
  for (let index = range.end - 1; index > range.start; index -= 1) {
    if (hasFinalAssistantAnswer(messages[index])) return index;
  }
  for (let index = range.end - 1; index > range.start; index -= 1) {
    if (messages[index]?.role === "assistant") return index;
  }
  return -1;
}

function hasDisplayableProcessMessage(message: AgentMessage): boolean {
  if (message.role === "assistant") {
    return getDisplayableAssistantBlocks(message as AssistantMessage).length > 0;
  }
  return message.role === "custom" || message.role === "bashExecution";
}

function countToolCallBlocks(blocks: AssistantContentBlock[]): number {
  return blocks.filter((block) => block.type === "toolCall").length;
}

function processDescriptor(
  context: SessionContext,
  range: TurnRange,
  finalAssistantIndex: number,
): DeferredProcessDescriptor | null {
  const processIndices: number[] = [];
  for (let index = range.start + 1; index < finalAssistantIndex; index += 1) {
    processIndices.push(index);
  }

  const finalAssistant = context.messages[finalAssistantIndex] as AssistantMessage;
  const finalSplit = splitFinalAssistantBlocks(finalAssistant);
  let messageCount = processIndices.filter((index) => hasDisplayableProcessMessage(context.messages[index])).length;
  if (finalSplit.processBlocks.length > 0) messageCount += 1;
  for (let index = finalAssistantIndex + 1; index < range.end; index += 1) {
    if (hasDisplayableProcessMessage(context.messages[index])) messageCount += 1;
  }
  if (messageCount === 0) return null;

  let toolCallCount = countToolCallBlocks(finalSplit.processBlocks);
  for (let index = range.start + 1; index < range.end; index += 1) {
    if (index === finalAssistantIndex) continue;
    const message = context.messages[index];
    if (message.role === "assistant") {
      toolCallCount += countToolCallBlocks(getDisplayableAssistantBlocks(message as AssistantMessage));
    }
  }

  return {
    kind: "deferred-process",
    anchorEntryId: context.entryIds[range.start],
    messageCount,
    toolCallCount,
  };
}

function shellTurn(context: SessionContext, range: TurnRange): DeferredProcessPayload {
  const messages = context.messages;
  const entryIds = context.entryIds;
  const finalAssistantIndex = findFinalAssistantIndex(messages, range);

  // A legacy prefix without a user/compaction anchor cannot be reconstructed by
  // the turn endpoint reliably. Keep it intact; this is rare and correctness wins.
  if (!isTurnAnchor(messages[range.start]) || finalAssistantIndex === -1) {
    return {
      messages: messages.slice(range.start, range.end),
      entryIds: entryIds.slice(range.start, range.end),
    };
  }

  const descriptor = processDescriptor(context, range, finalAssistantIndex);
  const finalAssistant = messages[finalAssistantIndex] as AssistantMessage;
  const { answerBlocks } = splitFinalAssistantBlocks(finalAssistant);
  const finalAnswer: AssistantMessage = {
    ...finalAssistant,
    // Keep an empty assistant shell when the turn has process output but no
    // answer. ChatWindow then still groups the deferred process correctly.
    content: answerBlocks,
  };

  const shellMessages: AgentMessage[] = [messages[range.start]];
  const shellEntryIds = [entryIds[range.start]];
  if (descriptor) {
    shellMessages.push({
      role: "custom",
      customType: DEFERRED_PROCESS_CUSTOM_TYPE,
      content: "",
      display: false,
      details: descriptor,
    });
    shellEntryIds.push(`deferred:${descriptor.anchorEntryId}`);
  }
  shellMessages.push(finalAnswer);
  shellEntryIds.push(entryIds[finalAssistantIndex]);

  return { messages: shellMessages, entryIds: shellEntryIds };
}

export function summarizeSessionMessages(messages: AgentMessage[]): SessionAggregate {
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  let userMessages = 0;
  let assistantMessages = 0;
  let toolCalls = 0;
  let toolResults = 0;
  let cost = 0;

  for (const message of messages) {
    if (message.role === "user") userMessages += 1;
    if (message.role === "toolResult") toolResults += 1;
    if (message.role !== "assistant") continue;
    assistantMessages += 1;
    toolCalls += message.content.filter((block) => block.type === "toolCall").length;
    const usage = message.usage;
    if (!usage) continue;
    tokens.input += usage.input ?? 0;
    tokens.output += usage.output ?? 0;
    tokens.cacheRead += usage.cacheRead ?? 0;
    tokens.cacheWrite += usage.cacheWrite ?? 0;
    cost += usage.cost?.total ?? 0;
  }
  tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;

  return {
    userMessages,
    assistantMessages,
    toolCalls,
    toolResults,
    totalMessages: messages.length,
    tokens,
    cost,
  };
}

function clampTurnLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_SESSION_TURN_LIMIT;
  return Math.max(1, Math.min(MAX_SESSION_TURN_LIMIT, Math.floor(value!)));
}

/**
 * Return a complete-turn window from a compaction-aware context. The full
 * context is still available server-side for stats and AgentSession startup,
 * but only this bounded page crosses the network and enters React state.
 */
export function windowSessionContext(
  context: SessionContext,
  options: WindowSessionContextOptions = {},
): SessionContext {
  const ranges = getTurnRanges(context.messages);
  const aggregate = summarizeSessionMessages(context.messages);
  const turnLimit = clampTurnLimit(options.turnLimit);

  let endRangeIndex = ranges.length;
  if (options.beforeEntryId) {
    const beforeMessageIndex = context.entryIds.indexOf(options.beforeEntryId);
    if (beforeMessageIndex === -1) {
      endRangeIndex = 0;
    } else {
      const containingRange = ranges.findIndex((range) => (
        beforeMessageIndex >= range.start && beforeMessageIndex < range.end
      ));
      endRangeIndex = containingRange === -1 ? 0 : containingRange;
    }
  }

  const startRangeIndex = Math.max(0, endRangeIndex - turnLimit);
  const selectedRanges = ranges.slice(startRangeIndex, endRangeIndex);
  const startMessageIndex = selectedRanges[0]?.start ?? 0;
  const pagePayload: DeferredProcessPayload = { messages: [], entryIds: [] };

  for (const range of selectedRanges) {
    const payload = options.deferProcess
      ? shellTurn(context, range)
      : {
          messages: context.messages.slice(range.start, range.end),
          entryIds: context.entryIds.slice(range.start, range.end),
        };
    pagePayload.messages.push(...payload.messages);
    pagePayload.entryIds.push(...payload.entryIds);
  }

  const page: SessionHistoryPage = {
    hasMore: startRangeIndex > 0,
    beforeEntryId: selectedRanges.length > 0 ? context.entryIds[startMessageIndex] : null,
    remainingMessages: startMessageIndex,
    totalMessages: context.messages.length,
    totalTurns: ranges.length,
    aggregate,
  };

  return {
    ...context,
    messages: pagePayload.messages,
    entryIds: pagePayload.entryIds,
    page,
  };
}

/** Build the data hidden behind one collapsed process-details row. */
export function buildDeferredProcessPayload(
  context: SessionContext,
  anchorEntryId: string,
): DeferredProcessPayload | null {
  const anchorIndex = context.entryIds.indexOf(anchorEntryId);
  if (anchorIndex === -1) return null;
  const range = getTurnRanges(context.messages).find((candidate) => candidate.start === anchorIndex);
  if (!range || !isTurnAnchor(context.messages[range.start])) return null;

  const finalAssistantIndex = findFinalAssistantIndex(context.messages, range);
  if (finalAssistantIndex === -1) return { messages: [], entryIds: [] };

  const payload: DeferredProcessPayload = { messages: [], entryIds: [] };
  for (let index = range.start + 1; index < finalAssistantIndex; index += 1) {
    payload.messages.push(context.messages[index]);
    payload.entryIds.push(context.entryIds[index]);
  }

  const finalAssistant = context.messages[finalAssistantIndex] as AssistantMessage;
  const { processBlocks } = splitFinalAssistantBlocks(finalAssistant);
  if (processBlocks.length > 0) {
    payload.messages.push({ ...finalAssistant, content: processBlocks, usage: undefined });
    payload.entryIds.push(context.entryIds[finalAssistantIndex]);
  }

  for (let index = finalAssistantIndex + 1; index < range.end; index += 1) {
    payload.messages.push(context.messages[index]);
    payload.entryIds.push(context.entryIds[index]);
  }
  return payload;
}

export function hasRenderableAssistantAnswer(message: AssistantMessage): boolean {
  return splitFinalAssistantBlocks(message).answerBlocks.length > 0
    || Boolean(getAssistantErrorMessage(message));
}

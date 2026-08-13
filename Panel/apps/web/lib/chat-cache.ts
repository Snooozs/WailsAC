import type { ChatMessage } from "@wails/types";

const MAX_CHAT_MESSAGES = 100;

export function upsertChatMessage(
  messages: ChatMessage[] | undefined,
  incoming: ChatMessage
): ChatMessage[] {
  return [...(messages ?? []).filter((message) => message.id !== incoming.id), incoming]
    .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
    .slice(-MAX_CHAT_MESSAGES);
}

export function removeChatMessage(messages: ChatMessage[] | undefined, messageId: string): ChatMessage[] {
  return (messages ?? []).filter((message) => message.id !== messageId);
}

// The target chat feature's names (_plans/target-chat-and-attachments.md, 3.1): its sessions are
// keyed `target-chat:<id>`, its files linked as `target_chat`, its activity `target_chat`.
export const TARGET_CHAT_FEATURE = 'target-chat';
export const TARGET_CHAT_OWNER = 'target_chat' as const;
export const TARGET_CHAT_ACTIVITY = 'target_chat';
// The in-process tool server a conversation's tools are served from: `mcp__target__propose`.
export const TARGET_TOOLS_SERVER = 'target';
// Its purpose on the base conversation (_plans/mvp-rework/02-base-conversation.md): the value of
// `agent_execution.conversations.purpose` on its rows, which every query of its store filters on.
export const TARGET_CHAT_PURPOSE = 'target_chat';

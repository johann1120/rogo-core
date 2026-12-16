// The `target_chat` purpose's one view, registered (_plans/conversation-windows-and-detail-level.md,
// 3.1, 3.4): `TargetChatView` renders the chat from its conversation's id, docked, in a dialog or
// in its own window. The window is called "Assistant", as the thread names who answers, and the
// chat shows no tool calls (`<TargetChat>` passes the base `tools="hidden"`). `registeredViews.ts`
// imports this module for its registration. Not a client module: the window's server page reads
// `title` through it, and renders `View` (a client component) by reference.

import { registerConversationView } from '@/agent-execution/components/conversation/conversationViews';

import { TargetChatView } from './TargetChatView';

registerConversationView('target_chat', {
  View: TargetChatView,
  title: () => 'Assistant',
  tools: 'hidden',
});

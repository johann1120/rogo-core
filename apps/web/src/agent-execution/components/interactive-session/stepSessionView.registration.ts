// The `cr_step` purpose's one view, registered (_plans/conversation-windows-and-detail-level.md,
// 3.4): `StepSessionView` renders a CR step's hosted session from its conversation's id (the
// ticket's), docked on the CR page or in its own window. The conversation carries no ref — the
// purpose answers from the ticket — so the window is called "Step session" and the view names the
// CR and the activity itself. Its tool calls are the activity line's feed, never the thread's
// (`<StepSessionView>` passes the base `tools="hidden"`). `registeredViews.ts` imports this module
// for its registration. Not a client module: the window's server page reads `title` through it,
// and renders `View` (a client component) by reference.

import { registerConversationView } from '@/agent-execution/components/conversation/conversationViews';

import { StepSessionView } from './StepSessionView';

registerConversationView('cr_step', {
  View: StepSessionView,
  title: () => 'Step session',
  tools: 'hidden',
});

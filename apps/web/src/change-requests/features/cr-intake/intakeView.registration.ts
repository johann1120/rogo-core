// Intake's one view, registered for its purpose (_plans/conversation-windows-and-detail-level.md,
// 3.1 and 3.4): `IntakeView` renders the intake's room from its conversation alone, docked on the
// intake's page and in its own window. Its tool calls go to the activity line's feed, never the
// thread (`tools: 'hidden'`). Not a client module: the window's server page reads `title` through
// it (`registeredViews.ts` loads it).

import { registerConversationView } from '@/agent-execution/components/conversation/conversationViews';

import { IntakeView } from './IntakeView';

registerConversationView('cr_intake', {
  View: IntakeView,
  title: () => 'Intake',
  tools: 'hidden',
});

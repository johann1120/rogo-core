// The `run_copy` purpose's one view, registered (_plans/conversation-windows-and-detail-level.md,
// 3.1 and 3.4): a person's copy of a running headless step (`RunCopyView`), docked under the run's
// thread and in its own window. Its tool calls follow the person's detail level. Not a client
// module: the window's server page reads the title through the registry (`registeredViews.ts`
// imports this file).

import { registerConversationView } from '@/agent-execution/components/conversation/conversationViews';

import { RunCopyView } from './RunCopyView';

registerConversationView('run_copy', {
  View: RunCopyView,
  title: () => 'A copy of the run',
  tools: 'level',
});

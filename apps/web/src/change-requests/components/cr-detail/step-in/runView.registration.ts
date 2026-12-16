// The `headless_run` purpose's one view, registered (_plans/conversation-windows-and-detail-level.md,
// 3.1 and 3.4): a headless step's run (`RunView`), docked on the step's card and in its own window.
// Its tool calls follow the person's detail level. Not a client module: the window's server page
// reads the title through the registry (`registeredViews.ts` imports this file).

import { registerConversationView } from '@/agent-execution/components/conversation/conversationViews';

import { RunView } from './RunView';

registerConversationView('headless_run', {
  View: RunView,
  title: () => 'The run',
  tools: 'level',
});

// The `assist` purpose's one view, registered (_plans/intake-reruns-and-ask-about-intake.md, 4.8):
// every Ask, named from its conversation's ref ("Ask about CR-<n>", "Ask"). Without it an `assist`
// conversation would fall back to the base view and lose End / Start a new one and its window hints.

import { registerConversationView } from '@/agent-execution/components/conversation/conversationViews';
import { AskView } from './AskView';
import { askRefOf, askTitle } from './askRef';

registerConversationView('assist', {
  View: AskView,
  title: (conversation) => askTitle(askRefOf(conversation.ref)),
  tools: 'level',
});

// Every purpose's one view, registered (_plans/conversation-windows-and-detail-level.md, 3.1): each
// import below is a purpose's own registration module, which calls `registerConversationView` at
// load. `ConversationView` imports this file, so the client has every view; the window's server
// page imports it too, for the registration's `title` and to render its `View`.

import '@/agent-execution/components/assist/askView.registration';
import '@/work-tracking/components/target-chat/targetChatView.registration';
import '@/change-requests/features/cr-intake/intakeView.registration';
import '@/agent-execution/components/interactive-session/stepSessionView.registration';
import '@/change-requests/components/cr-detail/step-in/runView.registration';
import '@/change-requests/components/cr-detail/step-in/runCopyView.registration';
import '@/agent-execution/components/pictures/pictureEvents.registration';

import { DOCKED_MAX_HEIGHT } from '@/agent-execution/components/conversation/dockedBox';

// The one box a run's conversation sits in on a step's card — the watched thread and the chat the
// same size, its height every docked conversation's (`DOCKED_MAX_HEIGHT`): sized to the pane it sits in,
// so a big window is used and the step's other panels (gate summary, scope, diff) stay a scroll
// away. A bounded height is also what lets `Thread` follow the newest line: without one its
// scroller grows with the content and there is nothing to scroll. While the run is in its own
// window the box holds only the base's one line (`data-popped-out`), so it gives up its height.
export const RUN_BOX_CLASS = `${DOCKED_MAX_HEIGHT} rounded-md border bg-card has-[[data-popped-out]]:min-h-0`;

// The same box in the run's own window: the window's full height, the step-in bar under it.
export const RUN_WINDOW_BOX_CLASS = 'min-h-0 flex-1 rounded-lg border bg-card';

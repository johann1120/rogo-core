import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import { toolCallsOf } from './agent-trace.routes.js';

export const AGENT_TRACE_TOOLS = {
  cr_tool_calls: {
    effect: 'read',
    description:
      'Every tool call of one attempt (`activityRecordId`), by turn: the tool, its whole input and whether it failed. cr_transcript shows the same attempt with inputs cut short.',
    run: (_by, { changeRequestId, activityRecordId }) =>
      toolCallsOf(changeRequestId, activityRecordId),
  },
} as const satisfies Partial<EditorTools>;

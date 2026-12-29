import { AGENT_TRACE_TOOLS } from '../agent-execution/features/agent-trace/editor-tools.js';
import { AGENT_TOOLS } from '../agent-execution/features/agents/editor-tools.js';
import { TICKET_SESSION_TOOLS } from '../agent-execution/features/interactive-tickets/editor-tools.js';
import { INTAKE_EDITOR_TOOLS } from '../change-requests/features/cr-intake/editor-tools.js';
import { CHANGE_REQUEST_EDITOR_TOOLS } from '../change-requests/features/editor-tools.js';
import { STEP_IN_TOOLS } from '../change-requests/features/step-in/editor-tools.js';
import { CAPABILITY_TOOLS } from '../dispatch/features/capabilities/editor-tools.js';
import { DISPATCH_EDITOR_TOOLS } from '../dispatch/features/editor-tools.js';
import { IN_FLIGHT_EDITOR_TOOLS } from '../dispatch/features/in-flight/editor-tools.js';
import { KNOWN_FACT_TOOLS } from '../governance/features/known-facts/editor-tools.js';
import { MODEL_TOOLS } from '../models/features/editor-tools.js';
import { OPERATOR_TOOLS } from '../organization/features/identity/operator-tools.js';
import { PEOPLE_TOOLS } from '../organization/features/identity/people-tools.js';
import { TREE_TOOLS } from '../organization/features/identity/tree-tools.js';
import type { EditorTools } from '../platform/core/agent-toolsets/EditorTools.port.js';
import { INBOX_TOOLS } from '../platform/features/inbox/editor-tools.js';
import { SETTING_TOOLS } from '../platform/features/settings/editor-tools.js';
import { PRODUCT_EDITOR_TOOLS } from '../product/features/product/editor-tools.js';
import { BOT_HOOK_TOOLS } from '../run-insights/features/bot-hooks/editor-tools.js';
import { WORK_ITEM_EDITOR_TOOLS } from '../work-tracking/features/work-items/editor-tools.js';

export const EDITOR_TOOLS: EditorTools = {
  ...OPERATOR_TOOLS,
  ...PEOPLE_TOOLS,
  ...TREE_TOOLS,
  ...SETTING_TOOLS,
  ...INBOX_TOOLS,
  ...AGENT_TOOLS,
  ...MODEL_TOOLS,
  ...CAPABILITY_TOOLS,
  ...BOT_HOOK_TOOLS,
  ...WORK_ITEM_EDITOR_TOOLS,
  ...STEP_IN_TOOLS,
  ...TICKET_SESSION_TOOLS,
  ...AGENT_TRACE_TOOLS,
  ...CHANGE_REQUEST_EDITOR_TOOLS,
  ...INTAKE_EDITOR_TOOLS,
  ...KNOWN_FACT_TOOLS,
  ...DISPATCH_EDITOR_TOOLS,
  ...IN_FLIGHT_EDITOR_TOOLS,
  ...PRODUCT_EDITOR_TOOLS,
};

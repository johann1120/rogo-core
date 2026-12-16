// Governance's run tools (model-step-tools Phase 5), for the composition root's table.

import { codeMapTool } from './code-map.js';
import { decisionsTool } from './decisions.js';
import { documentTool } from './documents.js';
import { obligationsTool } from './obligations.js';

export const governanceRunTools = [
  documentTool,
  obligationsTool,
  codeMapTool,
  decisionsTool,
] as const;

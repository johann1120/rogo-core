// A small Rogo toolset catalog for a unit spec that opens a conversation's session without the
// domains behind the real tables (_plans/mvp-rework/11-rogo-toolsets.md, R5): `rogo-cr`'s read rows
// and `rogo-ops`' `system_status`, each answering what it was called with. 12's `TOOL_ACCESS` and
// guard apply as to the real rows (they are keyed by the same names).

import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import {
  type CatalogTool,
  registerToolset,
} from '../../src/platform/core/agent-toolsets/Toolsets.port.js';

function read(name: string): CatalogTool {
  return {
    name,
    description: `the ${name} read`,
    inputShape: { changeRequestId: z.string() },
    effect: 'read',
    card: false,
    callers: 'any',
    run: (_caller, args) => Promise.resolve({ tool: name, args }),
  };
}

const CR_READS = [
  'explain_cr',
  'cr_changes',
  'cr_documents',
  'cr_events',
  'cr_logs',
  'cr_audit',
  'cr_timing',
  'redo_preview',
];

const errorOf = (error: unknown) => ({
  code: 'FAILED',
  status: 500,
  message: errorMessage(error),
});

export function registerFakeToolsets(): void {
  registerToolset({ id: 'rogo-cr', tools: CR_READS.map((name) => read(name)), errorOf });
  registerToolset({
    id: 'rogo-ops',
    tools: [
      {
        name: 'system_status',
        description: 'whether Rogo can work',
        inputShape: {},
        effect: 'read',
        card: false,
        callers: 'any',
        run: () => Promise.resolve({ ok: true }),
      },
    ],
    errorOf,
  });
}

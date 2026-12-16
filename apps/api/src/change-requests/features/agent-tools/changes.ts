// The changes' run tools (model-step-tools 4.2): `changes` — what the change request changed in a
// scope, Rogo's records listed apart (`cr-changes.ts`). Presentation only.

import { z } from 'zod';

import { pagedResult } from '../../../agent-execution/core/ports/session-tool-pager.js';
import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { RUN_SCOPES, type RunScope } from '../../../shared/core/ports/run-git.js';
import { crRunTool } from '../../core/run-tools/run-facts.js';
import { ScopeUnavailableError } from '../../core/scope/cr-changes.js';

export const changesTool = crRunTool({
  name: 'changes',
  description:
    'What this change request changed, from git, in a scope: `cr` (against its base, the ' +
    'default), `phase` (the running phase), `since_review` (since the tree the last review ' +
    'judged) or `target_since_base` (what landed on the target branch since the change began). ' +
    "`files` are the change, authored governance included; `records` are Rogo's own generated " +
    'records, never part of the change. Untracked files are included. Use `diff` for a file.',
  inputShape: {
    scope: z.enum(RUN_SCOPES).optional(),
    page: z.string().max(20).optional(),
  },
  needs: ['changes', 'responseLimit'],
  bind: (facts) => async (input) => {
    const scope = (input['scope'] as RunScope | undefined) ?? 'cr';
    try {
      const changes = await facts.changes(scope);
      return pagedResult(
        changes,
        facts.responseLimit,
        typeof input['page'] === 'string' ? input['page'] : null,
      );
    } catch (error) {
      if (error instanceof ScopeUnavailableError) throw new ToolCallRefusedError(error.message);
      throw error;
    }
  },
});

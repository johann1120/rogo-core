// Governance's `document` tool (model-step-tools 5.2): a control document's full text by id, in
// place of a model's `cat` over `_rogo/`. Presentation only — the name, the input, the description
// and one call into `document-read.ts`, which reads the change request's pinned superset and says
// whether the activity owes the document or may only read it. A long body is paged within the run's
// result ceiling.

import { z } from 'zod';

import { pageItems, TEXT_SPLIT } from '../../../agent-execution/core/ports/session-tool-pager.js';
import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { runTool } from '../../../agent-execution/core/run-tools/RunTools.port.js';
import {
  DocumentReadRefused,
  listRunDocuments,
  type RunDocuments,
  readRunDocument,
} from '../../core/document-driven-governance/document-read.js';
import type { GovernanceRunFacts } from '../../core/run-tools/run-facts.js';

const governanceTool = runTool<GovernanceRunFacts>();

async function documentText(documents: RunDocuments, id: string) {
  try {
    return await readRunDocument(documents, id);
  } catch (error) {
    if (error instanceof DocumentReadRefused) throw new ToolCallRefusedError(error.message);
    throw error;
  }
}

export const documentTool = governanceTool({
  name: 'document',
  description:
    "A control document's full text by its id, as the change request pinned it at design " +
    'triage (an edit to `_rogo/` since then is not seen). Each answer says whether this ' +
    'activity owes the document or may only read it; reading one never adds to what you owe. ' +
    'With no `id`: every document you can read, each marked owed or not.',
  inputShape: {
    id: z.string().min(1).max(120).optional(),
    page: z
      .string()
      .max(20)
      .optional()
      .describe('Only to read on: the `next` an earlier answer to the same id returned.'),
  },
  needs: ['documents', 'responseLimit'],
  bind: (facts) => async (input) => {
    if (typeof input['id'] !== 'string') return await listRunDocuments(facts.documents);
    const { body, ...head } = await documentText(facts.documents, input['id']);
    return pageItems([body], {
      cursor: typeof input['page'] === 'string' ? input['page'] : null,
      limit: facts.responseLimit,
      split: TEXT_SPLIT,
      render: (piece) => ({ ...head, body: piece.items.join(''), next: piece.next }),
    });
  },
});

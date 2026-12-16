// The code map's promotion trigger (architect-grooms-the-code-map Phase 4):
// an approved design review is the moment a proposed map change becomes map
// files on the CR branch — the central list `_rogo/functional-area-list.yaml`
// and the folder policies pointing at it, or, in a repository on the older
// format, the folder's own policy file (`promote-map.ts`).
//
// The same hook the decision store hangs off
// (`design-decision-driven-governance/on-approval`) and for the same reasons:
// it fires exactly when a human — or the headless reviewer — says yes, it
// needs no workflow change, and the files it writes ride in the same PR as
// the code they describe. Written at approval rather than by the developer,
// so the area exists in the map by the time the commit step compiles it and
// the scope verdict counts code landing there as expected — which closes the
// chicken-and-egg the plan names.
//
// Best-effort by design: a map that could not be written must never fail a
// review a human already approved. It reports what happened and lets the
// caller log it.
//
// Since the CR functional area list (_plans/mvp-rework/15-functional-domain-gates.md) the CODER
// creates a new functional area, in the phase the plan names, with `write_functional_area` — the
// same writer. Promotion on approval stays only for a change request from before 15 (no intake
// revision of the list): an in-flight CR whose design proposed an area still gets it written. Its
// design's proposals are its `mapProposal`, or — for a design it ran after the deploy — its
// list's new and amended entries.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the worktree root */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { MapProposal } from '@rogo/api-schemas';
import {
  crFunctionalAreaEntrySchema,
  mapProposalSchema,
  readDoerDelivery,
} from '@rogo/api-schemas';
import type { AgentArtifact } from '../../../agent-execution/core/domain/agent.js';
import {
  currentFunctionalAreaList,
  toMapProposal,
} from '../../../change-requests/core/domain/functional-area-list.js';
import { getPriorOutputReader } from '../../../change-requests/core/ports/PriorOutputReader.port.js';
import {
  approvedDesignReview,
  type PromotionTrigger,
} from '../design-decision-driven-governance/on-approval.js';

import { nullOnReadFailure } from '../read-failure.js';
import { compileAreaIndex } from './area-map.js';
import { promoteMapProposals } from './promote-map.js';

export interface MapPromotionOutcome {
  ran: boolean;
  artifacts: AgentArtifact[];
  addedIds: string[];
  amendedIds: string[];
  warnings: string[];
}

const IDLE: MapPromotionOutcome = {
  ran: false,
  artifacts: [],
  addedIds: [],
  amendedIds: [],
  warnings: [],
};

export async function promoteMapOnApproval(input: PromotionTrigger): Promise<MapPromotionOutcome> {
  if (!approvedDesignReview(input)) return IDLE;
  // A CR the list gates is the coder's to write (15): approval writes nothing.
  const list = await currentFunctionalAreaList(input.changeRequestId);
  if (list?.gated === true) return IDLE;

  const design = await getPriorOutputReader().latestOutput(
    input.changeRequestId,
    'solution_architect',
  );
  const proposals = mapProposalsOf(design);
  if (proposals.length === 0) return IDLE;

  const result = await promoteMapProposals({
    crNumber: input.crNumber,
    proposals,
    index: await compileAreaIndex(input.worktreePath),
    // Unreadable is still null (the promotion names it in its warnings); the read failure is
    // logged (16.2).
    readFile: (relativePath) =>
      readFile(path.join(input.worktreePath, relativePath), 'utf8').catch(
        nullOnReadFailure('code_map.promotion.unreadable', { path: relativePath }),
      ),
  });
  return { ran: true, ...result };
}

// The design's proposals, as the design persisted them. Anything that does
// not parse is skipped rather than thrown on: a malformed entry must not
// block an approval, and the design gate already refused what it could.
function mapProposalsOf(design: Record<string, unknown> | null): MapProposal[] {
  const payload = design == null ? null : readDoerDelivery(design).read.payloads.stored;
  if (payload === null || typeof payload !== 'object') return [];
  const proposals = (payload as Record<string, unknown>)['mapProposal'];
  const fromProposal = Array.isArray(proposals)
    ? proposals
        .map((entry) => mapProposalSchema.safeParse(entry))
        .filter((parsed) => parsed.success)
        .map((parsed) => parsed.data)
    : [];
  if (fromProposal.length > 0) return fromProposal;
  const list = (payload as Record<string, unknown>)['functionalAreas'];
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    const parsed = crFunctionalAreaEntrySchema.safeParse(entry);
    const proposal = parsed.success ? toMapProposal(parsed.data) : null;
    return proposal === null ? [] : [proposal];
  });
}

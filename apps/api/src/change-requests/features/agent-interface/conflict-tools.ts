// The merge-conflict gated tool (_plans/change-request-agent-interface.md 4.5): `resolve_conflict`,
// one tool with an `action`, each through the service its route calls (`features/base-conflict.ts`):
//
//   decide   `decideConflict`     POST …/base-conflict/items/:itemId/decision
//   propose  `proposeAgain`       POST …/base-conflict/propose
//   merge    `mergeBaseConflict`  POST …/base-conflict/merge (the merge, then Resume)
//
// Always a person's approval (`GATED_TOOL_NAMES`). The fingerprint is the open merge conflict the
// call names — its id, the target's sha and the change request's head it merged — and what the
// action acts on: the item and its proposal and decision (`decide`), where Claude's proposal stands
// (`propose`), every item's decision and whether the change request is parked on it (`merge`).
// Texts are fingerprinted by their hash. A call that names a merge conflict that is not the change
// request's open one is refused at once (409 BASE_CONFLICT_CHANGED), as the route refuses it; met
// on an approve, the request fails with that message and nothing is done.

import { type BaseConflictView, resolveConflictInputSchema } from '@rogo/api-schemas';

import { actorId } from '../../../shared/core/domain/actor.js';
import { shortDigest } from '../../../shared/core/domain/content-digest.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';
import {
  BaseConflictChangedError,
  ConflictNotFoundError,
  decideConflict,
  proposeAgain,
  readBaseConflictView,
} from '../../core/pipeline/base-conflict/index.js';
import { mergeBaseConflict } from '../base-conflict.js';
import { type ActOutcome, type ActTool, actTool, type Gathered } from './act-tools.js';
import { refusalOf } from './draft-tools.js';

type Item = BaseConflictView['items'][number];

// A text in the fingerprint: its hash, so a long resolution never sits in the request's facts.
function digest(text: string | null): string | null {
  return text === null ? null : shortDigest(text, 16);
}

function decisionState(item: Item) {
  const d = item.decision;
  return d === null ? null : { outcome: d.outcome, text: digest(d.text), by: d.by, at: d.at };
}

function proposalState(item: Item) {
  const p = item.proposal;
  return p === null ? null : { choice: p.choice, text: digest(p.text) };
}

// The change request's open merge conflict, when it is the one the call names; else the route's
// refusals: 404 no change request, 409 BASE_CONFLICT_CHANGED.
async function namedConflict(
  changeRequestId: string,
  baseConflictId: string,
): Promise<BaseConflictView> {
  const view = await readBaseConflictView(changeRequestId);
  if (view === undefined) throw notFound('ChangeRequest', changeRequestId);
  if (view === null) {
    throw new BaseConflictChangedError(
      'This change request has no open merge conflict: it was merged or replaced. Read it again (conflict_status).',
    );
  }
  if (view.id !== baseConflictId) {
    throw new BaseConflictChangedError(
      'A newer check replaced this merge conflict with another one. Read it again (conflict_status).',
    );
  }
  return view;
}

function itemOf(view: BaseConflictView, itemId: string | undefined): Item {
  const item = view.items.find((i) => i.id === itemId);
  if (item === undefined) throw new ConflictNotFoundError(itemId ?? '-');
  return item;
}

const resolveConflict = actTool({
  name: 'resolve_conflict',
  description:
    'Act on the change request’s open merge conflict (`baseConflictId`, from `conflict_status`): `decide` one conflict (`itemId`, `outcome` approved|edited|left|right, `text` for edited; a whole-file conflict takes left or right), `propose` — ask Claude again after its proposal failed — or `merge` — write and push the merge from every decision, then Resume. Always asks a person first (your editor asks you before it runs); nothing changes until a person approves.',
  input: resolveConflictInputSchema,
  async gather(_system, args): Promise<Gathered> {
    const view = await namedConflict(args.changeRequestId, args.baseConflictId);
    const facts: Record<string, unknown> = {
      changeRequestId: args.changeRequestId,
      action: args.action,
      baseConflictId: view.id,
      targetSha: view.targetSha,
      oursSha: view.oursSha,
    };
    switch (args.action) {
      case 'decide': {
        const item = itemOf(view, args.itemId);
        facts['item'] = {
          id: item.id,
          proposal: proposalState(item),
          decision: decisionState(item),
        };
        break;
      }
      case 'propose': {
        facts['proposalState'] = view.proposalState;
        break;
      }
      case 'merge': {
        facts['parked'] = view.parked;
        facts['items'] = view.items
          .map((item) => ({ id: item.id, decision: decisionState(item) }))
          .toSorted((a, b) => a.id.localeCompare(b.id));
        break;
      }
    }
    return {
      subject: { kind: 'change_request', id: args.changeRequestId },
      facts,
      policyFacts: { cr: null },
    };
  },
  async act(args, { by, audit }): Promise<ActOutcome> {
    const { changeRequestId, baseConflictId } = args;
    try {
      switch (args.action) {
        case 'decide': {
          const decided = await decideConflict({
            changeRequestId,
            baseConflictId,
            itemId: args.itemId ?? '',
            outcome: args.outcome ?? 'approved',
            text: args.text ?? null,
            by: actorId(by),
          });
          if (decided === null) throw notFound('ChangeRequest', changeRequestId);
          return {
            status: 'done',
            says: `Conflict ${decided.path} decided: ${args.outcome ?? 'approved'}.`,
            output: { itemId: decided.id, path: decided.path, decision: decided.decision },
          };
        }
        case 'propose': {
          if (!(await proposeAgain(changeRequestId, baseConflictId))) {
            throw notFound('ChangeRequest', changeRequestId);
          }
          return {
            status: 'done',
            says: 'Claude was asked again to propose a fix for the merge conflict.',
            output: { baseConflictId, proposalState: 'queued' },
          };
        }
        case 'merge': {
          const merged = await mergeBaseConflict(changeRequestId, { baseConflictId, by, audit });
          return {
            status: 'done',
            says: merged.resumed
              ? `Merged (${merged.mergeSha}) and resumed.`
              : `Merged (${merged.mergeSha}); the Resume was refused: ${merged.resumeError ?? '-'}.`,
            output: merged,
            // The Resume's `cr.control_requested` line carries the act's context.
            audited: merged.resumed,
          };
        }
      }
    } catch (error) {
      return refusalOf(error);
    }
  },
  // Whether an interrupted approved run already took effect: the decision stands as asked, the
  // proposal is queued again, the merge conflict is no longer the open one.
  async effectOf(args) {
    const view = await readBaseConflictView(args.changeRequestId);
    if (view === undefined) return { status: 'not_done' };
    const open = view !== null && view.id === args.baseConflictId;
    switch (args.action) {
      case 'decide': {
        if (!open) return { status: 'not_done' };
        const item = view.items.find((i) => i.id === args.itemId);
        if (item === undefined || item.decision?.outcome !== args.outcome) {
          return { status: 'not_done' };
        }
        return { status: 'done', output: { itemId: item.id, decision: item.decision } };
      }
      case 'propose': {
        return open && view.proposalState !== 'failed'
          ? {
              status: 'done',
              output: { baseConflictId: view.id, proposalState: view.proposalState },
            }
          : { status: 'not_done' };
      }
      case 'merge': {
        return open ? { status: 'not_done' } : { status: 'done' };
      }
    }
  },
  describe: (args) => {
    switch (args.action) {
      case 'decide': {
        return `Decide conflict ${args.itemId ?? '-'} of merge conflict ${args.baseConflictId} on change request ${args.changeRequestId}: ${args.outcome ?? '-'}.`;
      }
      case 'propose': {
        return `Ask Claude again to propose a fix for merge conflict ${args.baseConflictId} on change request ${args.changeRequestId}.`;
      }
      case 'merge': {
        return `Merge change request ${args.changeRequestId}'s merge conflict ${args.baseConflictId} from its decisions, push it and resume.`;
      }
    }
  },
});

export const CONFLICT_TOOLS = {
  resolve_conflict: resolveConflict,
} as const satisfies Record<string, ActTool>;

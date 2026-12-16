// An Epic's plan, reworked (_plans/initiatives-and-epics/detailed-design-stage4.md, 9b). The
// intake's kind stays `epic`, so its plan is recorded as an Epic's is; the strategy is picked by
// (kind, purpose): `epic` with `rework` is this one. The proposal is the whole next plan: every
// change request of the Epic that goes on carried as an entry (`existing`), the new ones beside
// them, the drafts it drops, and what changes for each started one.

import { reworkRules } from '../gate/rework.js';

import { epicKind } from './epic.js';
import type { IntakeKind } from './kind.js';

export const epicReworkKind: IntakeKind = {
  ...epicKind,
  promptSection: (workItem) =>
    [
      epicKind.promptSection(workItem),
      '',
      `## Reworking the plan of ${workItem.displayNumber}`,
      '',
      "This intake reworks the Epic's plan: its next version. The reason, the plan as it stands, each of its change requests with where it is and what it has done, and what landed since the plan was written are in the first message.",
      '1. Change any part of the plan — goals, decisions, contracts, components, waves — as the reason needs.',
      '2. Carry every change request that goes on as an entry of changeRequests with existing: { changeRequestId, action }. A draft (not started) is kept as it is (keep) or restated (restate: this entry is its new brief); a started one is kept, always, copying what it is.',
      '3. Drop a draft that is no longer needed: rework.drop, with why. Never drop or restate a started one.',
      '4. For each started change request the rework changes something for, say what in rework.affected: a person decides whether to redo it.',
      '5. New change requests go in changeRequests as in any intake, without existing.',
    ].join('\n'),
  // Its next plan carries the high-level design as the first one does; stated, not inherited
  // through the spread.
  blocks: ['high-level-design'],
  gateRules: [...epicKind.gateRules, reworkRules],
};

// The developer's level (design-levels-adoption 7.1): the developer delivers one phase of the plan
// as code, one code reviewer per assurance level judges it against the diff, and its delivery is
// held to the registered checks below. Its parent is the plan — its phase, whose files and steps it
// works (the trace check names the files it reports beyond them). Its stage is `code` (3.4): the
// `[code]` items of a document are on its list and on its code review's, on neither design's.
//
// The bottom level: nothing is below it, so its reviewers have no level to note a defect down to.
// The design levels above note down to it (`noteDownTo: 'developer'`): a defect a design reviewer
// sees below its level is one the code must not repeat.
//
// Pure data: the step tables are built from it (`pipeline/step-tables.ts`).

import { WORK_COMPLETION } from '../../doer-reviewer/completion-sources.js';
import type { LevelDefinition } from '../../doer-reviewer/level.js';

export const developerLevel: LevelDefinition = {
  completion: WORK_COMPLETION,
  id: 'developer',
  doer: 'developer',
  // `local_verification` runs beside each one at every level (the phase gate's placement,
  // `step-tables.ts`): it is the repository's checks, no reviewer of this level.
  reviewers: {
    1: ['code_review_l1'],
    2: ['code_review_l2'],
    3: ['code_review_l3'],
  },
  parent: 'planner',
  checks: [
    'obligation-ledger',
    // Advisory (design-levels-adoption 7.2, principle 9): every requirement's named spec is in the
    // work and on a verification manifest at the plan's last phase; recorded for the code review,
    // whose gate refuses an approval on a missing one.
    'code.requirement-specs',
    // Advisory (6.1): every file the developer reports is one its plan phase names.
    'design.trace',
  ],
  noteDownTo: null,
  stage: 'code',
  // A developer run stopped at its budget ceiling carries on as the same owner (budget
  // continuation): the phase's work is too long for one budget.
  continuesAcrossBudget: true,
  flow: 'doer-review-and-do',
  reviewAndFix: { revisedWork: 'code' },
  personDoerKeepsHandoff: true,
};

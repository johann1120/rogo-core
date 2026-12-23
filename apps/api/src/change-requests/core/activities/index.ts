// The activity roster: importing this module registers every structured
// contract exactly once.
//
// This is the OCP extension point (machinery §1.4) — adding a structured
// activity is a folder plus one line here. The executor, the runner, the
// persister and the workflow are closed against that change.

import { registerStructuredContract } from '../structured-contract/index.js';

import { codeReviewContract } from './code-review/index.js';
import { crReviewContract } from './cr-reviewer/index.js';
import { designReviewContract, detailedDesignReviewContract } from './design-review/index.js';
import { designTriageContract } from './design-triage/index.js';
import { detailedDesignContract } from './detailed-design/index.js';
import { developerContract } from './developer/index.js';
import { planReviewContract } from './plan-review/index.js';
import { planningTriageContract } from './planning-triage/index.js';
import { releasePlanContract } from './release-plan/index.js';
import { requestIntakeContract } from './request-intake/index.js';
import { solutionDesignContract } from './solution-design/index.js';
import { testDeterminationContract } from './test-determination/index.js';

export function registerActivityContracts(): void {
  registerStructuredContract(codeReviewContract);
  registerStructuredContract(crReviewContract);
  registerStructuredContract(designReviewContract);
  registerStructuredContract(designTriageContract);
  registerStructuredContract(detailedDesignContract);
  registerStructuredContract(detailedDesignReviewContract);
  registerStructuredContract(developerContract);
  registerStructuredContract(planReviewContract);
  registerStructuredContract(planningTriageContract);
  registerStructuredContract(releasePlanContract);
  registerStructuredContract(requestIntakeContract);
  registerStructuredContract(solutionDesignContract);
  registerStructuredContract(testDeterminationContract);
}

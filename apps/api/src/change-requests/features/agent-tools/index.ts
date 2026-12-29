// The change requests' run tool entries (model-step-tools 1.1), registered by the composition root.

import type { RunToolEntry } from '../../../agent-execution/core/run-tools/RunTools.port.js';
import type { CrRunFacts } from '../../core/run-tools/run-facts.js';
import { changesTool } from './changes.js';
import {
  baseChecksTool,
  checkEnvironmentTool,
  checkResultsTool,
  checkStatusTool,
  runCheckTool,
} from './checks.js';
import { editFilesTool, formatFilesTool, restoreFileTool } from './edits.js';
import {
  resetExperimentTool,
  runExperimentTool,
  viewScreenTool,
  writeExperimentTool,
} from './experiments.js';
import { mergeRunTools } from './merge.js';
import { classifyDoneMeansTool, performerOfTool } from './planning.js';
import { crRecordTool, phaseStepsTool } from './record.js';
import { reviewRunTools } from './reviews.js';
import { rogoCallTool, rogoToolsTool } from './rogo.js';
import {
  answerReadyCheckTool,
  checkClaimsTool,
  checkSubmissionTool,
  previewDocumentTool,
} from './submission.js';
import { triageRunTools } from './triage.js';
import { specFilesTool, verificationFactsTool } from './verification.js';

export const changeRequestRunTools: readonly RunToolEntry<CrRunFacts>[] = [
  runCheckTool,
  runExperimentTool,
  checkStatusTool,
  checkResultsTool,
  checkEnvironmentTool,
  baseChecksTool,
  writeExperimentTool,
  resetExperimentTool,
  viewScreenTool,
  checkSubmissionTool,
  previewDocumentTool,
  checkClaimsTool,
  answerReadyCheckTool,
  changesTool,
  restoreFileTool,
  editFilesTool,
  formatFilesTool,
  crRecordTool,
  specFilesTool,
  verificationFactsTool,
  classifyDoneMeansTool,
  performerOfTool,
  phaseStepsTool,
  // Step-specific tools (Phase 9): the reviews' and consolidators', the triage's, the merge's.
  ...reviewRunTools,
  ...triageRunTools,
  ...mergeRunTools,
  rogoToolsTool,
  rogoCallTool,
];

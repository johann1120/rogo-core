// The part kinds a run record holds, one registration line each
// (_plans/cr-retro/run-analysis-service.md, 4.1). A new kind is its module and a line here.

import type { HarnessTranscripts } from '../ports/HarnessTranscripts.port.js';
import type { RunCodeArchive } from '../ports/RunCodeArchive.port.js';
import type { RunLogSource } from '../ports/RunLogSource.port.js';
import type {
  AskedSource,
  ChangeRequestSource,
  EventSource,
  FunctionalAreaListSource,
  IntakeSource,
  ReviewSource,
  StepInSource,
  WorkSource,
} from '../ports/RunSources.port.js';
import type { WorkflowHistorySource } from '../ports/WorkflowHistorySource.port.js';
import { askedAssembler } from './asked.js';
import { AssemblerRegistry } from './assembler.js';
import { attemptAssembler } from './attempt.js';
import { codeAssembler } from './code.js';
import { crAssembler } from './cr.js';
import { eventsAssembler } from './events.js';
import { functionalAreaListAssembler } from './functional-area-list.js';
import { intakeAssembler } from './intake.js';
import { logsAssembler } from './logs.js';
import { phasesAssembler } from './phases.js';
import { redosAssembler } from './redos.js';
import { reviewsAssembler } from './reviews.js';
import { stepInsAssembler } from './step-ins.js';
import { transcriptAssembler } from './transcript.js';
import { workAssembler } from './work.js';
import { workflowHistoryAssembler } from './workflow-history.js';

export interface AssemblerSources {
  transcripts: HarnessTranscripts;
  code: RunCodeArchive;
  changeRequests: ChangeRequestSource;
  events: EventSource;
  intake: IntakeSource;
  work: WorkSource;
  asked: AskedSource;
  // The CR's review threads and follow-ups (design-review-convergence 8.9).
  reviews: ReviewSource;
  // The CR's step-ins (04-join-any-session); absent: no part.
  stepIns?: StepInSource;
  // The CR's functional area list revisions (15-functional-domain-gates); absent: no part.
  functionalAreaList?: FunctionalAreaListSource;
  history: WorkflowHistorySource;
  logs: RunLogSource;
  // The stack's log retention in milliseconds, read for every record (a live setting).
  logRetentionMs: () => Promise<number>;
  now: () => Date;
}

export function defaultAssemblers(sources: AssemblerSources): AssemblerRegistry {
  return new AssemblerRegistry()
    .registerAttempt(attemptAssembler())
    .registerAttempt(transcriptAssembler(sources.transcripts))
    .registerAttempt(codeAssembler(sources.code))
    .registerCr(crAssembler(sources.code))
    .registerCr(phasesAssembler(sources.changeRequests))
    .registerCr(redosAssembler(sources.changeRequests, sources.code))
    .registerCr(eventsAssembler(sources.events))
    .registerCr(intakeAssembler(sources.intake))
    .registerCr(workAssembler(sources.work))
    .registerCr(workflowHistoryAssembler(sources.history))
    .registerCr(logsAssembler(sources.logs, sources.now, sources.logRetentionMs))
    .registerCr(askedAssembler(sources.asked))
    .registerCr(reviewsAssembler(sources.reviews))
    .registerCr(stepInsAssembler(sources.stepIns ?? { stepInsOf: () => Promise.resolve([]) }))
    .registerCr(
      functionalAreaListAssembler(
        sources.functionalAreaList ?? { functionalAreaListOf: () => Promise.resolve([]) },
      ),
    );
}

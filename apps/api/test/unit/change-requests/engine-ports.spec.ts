import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  registerRogoTools,
  resetRogoTools,
} from '../../../src/agent-execution/core/ports/RogoTools.port.js';
import {
  featureRunPorts,
  inspectionPorts,
  intakePorts,
  settledPorts,
  stepPorts,
} from '../../../src/change-requests/core/engine-ports.js';
import {
  registerActivityRecordRepository,
  resetActivityRecordRepository,
} from '../../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerCrStore,
  resetCrStore,
} from '../../../src/change-requests/core/ports/CrStore.port.js';
import {
  registerFunctionalAreaListStore,
  resetFunctionalAreaListStore,
} from '../../../src/change-requests/core/ports/FunctionalAreaListStore.port.js';
import {
  registerPersonAskStore,
  resetPersonAskStore,
} from '../../../src/change-requests/core/ports/PersonAsks.port.js';
import {
  registerReviewFollowUps,
  resetReviewFollowUps,
} from '../../../src/change-requests/core/ports/ReviewFollowUps.port.js';
import {
  registerStepCommentService,
  resetStepCommentService,
} from '../../../src/change-requests/core/ports/StepCommentService.port.js';
import { resetCrRunTools } from '../../../src/change-requests/core/run-tools/registry.js';
import type { EnginePorts } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerKnownFactStore,
  resetKnownFactStore,
} from '../../../src/governance/core/ports/KnownFacts.port.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import {
  registerRunQuestions,
  resetRunQuestions,
} from '../../../src/run-insights/core/ports/RunQuestions.port.js';

const wired = { wired: true };
const BASE = ['audit', 'comments', 'persister', 'runTools'];
const SETTLED = [
  ...BASE,
  'functionalAreaLists',
  'knownFacts',
  'reviewProtocol',
  'runReads',
  'submissionWaivers',
];
const STEP = [...SETTLED, 'personAsks', 'runQuestions', 'workTree'];

const keys = (ports: EnginePorts) => Object.keys(ports).toSorted((a, b) => a.localeCompare(b));
const sorted = (names: string[]) => names.toSorted((a, b) => a.localeCompare(b));

beforeEach(() => {
  registerActivityRecordRepository(wired as never);
  registerArtifactPersister(wired as never);
  registerCrStore(wired as never);
  registerFunctionalAreaListStore(wired as never);
  registerReviewFollowUps(wired as never);
  registerStepCommentService(wired as never);
  registerKnownFactStore(wired as never);
  registerAuditEmitter(wired as never);
  registerRogoTools(wired as never);
  registerPersonAskStore(wired as never);
  registerRunQuestions(wired as never);
});
afterEach(() => {
  resetActivityRecordRepository();
  resetArtifactPersister();
  resetCrStore();
  resetFunctionalAreaListStore();
  resetReviewFollowUps();
  resetStepCommentService();
  resetKnownFactStore();
  resetAuditEmitter();
  resetRogoTools();
  resetPersonAskStore();
  resetRunQuestions();
});

describe('the ports each kind of run gets', () => {
  it.each<[string, () => EnginePorts, string[]]>([
    ['a headless step', () => stepPorts('headless'), [...STEP, 'rogoTools']],
    ['a hosted step', () => stepPorts('hosted'), STEP],
    ['a settled submission', settledPorts, SETTLED],
    ['an inspected submission', inspectionPorts, [...SETTLED, 'inspection']],
    ['a headless intake', () => intakePorts('headless'), [...BASE, 'runQuestions', 'rogoTools']],
    ['a hosted intake', () => intakePorts('hosted'), [...BASE, 'runQuestions']],
    ['a merge proposal', () => featureRunPorts('full'), [...BASE, 'rogoTools']],
    ['a run analysis', () => featureRunPorts('read'), [...BASE, 'rogoTools']],
    ['a repository question', () => featureRunPorts('none'), BASE],
  ])('%s', (_run, ports, expected) => {
    expect(keys(ports())).toEqual(sorted(expected));
  });

  it('only a run analysis is held to reads', () => {
    expect(featureRunPorts('read').rogoTools?.readOnly).toBe(true);
    expect(featureRunPorts('full').rogoTools?.readOnly).toBe(false);
    expect(stepPorts('headless').rogoTools?.readOnly).toBe(false);
  });

  it('a process with no run tools hands out no Rogo tools', () => {
    resetCrRunTools();
    expect(keys(featureRunPorts('full'))).toEqual(['audit', 'comments', 'persister']);
  });
});

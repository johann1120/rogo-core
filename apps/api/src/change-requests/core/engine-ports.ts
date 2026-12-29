import { findRogoTools } from '../../agent-execution/core/ports/RogoTools.port.js';
import { knownFactsEnginePorts } from '../../governance/core/known-facts/engine-port.js';
import { getAuditEmitter } from '../../platform/core/ports/AuditEmitter.port.js';
import { runQuestionsPort } from '../../run-insights/core/ports/RunQuestions.port.js';
import { getArtifactPersister } from './ports/ArtifactPersister.port.js';
import { findAskJudge } from './ports/AskJudge.port.js';
import { findClaimDisputes } from './ports/ClaimDisputes.port.js';
import { findPersonAskStore } from './ports/PersonAsks.port.js';
import { getStepCommentService } from './ports/StepCommentService.port.js';
import { functionalAreaListPorts, reviewProtocolPorts } from './review-protocol/engine-ports.js';
import { runToolsPorts } from './run-tools/registry.js';
import { runReadsPorts } from './scope/run-reads.js';
import type { EnginePorts } from './structured-contract/index.js';
import { workTreePorts } from './verification/work-tree-port.js';

export type RogoToolAccess = 'none' | 'read' | 'full';

function basePorts(rogoTools: RogoToolAccess): EnginePorts {
  const runTools = runToolsPorts();
  const tools = rogoTools === 'none' ? undefined : findRogoTools();
  return {
    persister: getArtifactPersister(),
    comments: getStepCommentService(),
    audit: getAuditEmitter(),
    ...runTools,
    ...(tools !== undefined &&
      runTools.runTools !== undefined && {
        rogoTools: { tools, readOnly: rogoTools === 'read' },
      }),
  };
}

function changeRequestPorts(rogoTools: RogoToolAccess): EnginePorts {
  return {
    ...basePorts(rogoTools),
    ...reviewProtocolPorts(),
    ...functionalAreaListPorts(),
    ...knownFactsEnginePorts(),
    ...runReadsPorts(),
  };
}

function personAskPorts(): Pick<EnginePorts, 'personAsks'> {
  const store = findPersonAskStore();
  if (store === undefined) return {};
  const judge = findAskJudge();
  const disputes = findClaimDisputes();
  return {
    personAsks: {
      store,
      ...(judge !== undefined && { judge }),
      ...(disputes !== undefined && { disputes }),
    },
  };
}

export function stepPorts(mode: 'headless' | 'hosted'): EnginePorts {
  return {
    ...changeRequestPorts(mode === 'headless' ? 'full' : 'none'),
    ...runQuestionsPort(),
    ...personAskPorts(),
    ...workTreePorts(),
  };
}

export function settledPorts(): EnginePorts {
  return changeRequestPorts('none');
}

export function inspectionPorts(): EnginePorts {
  return { ...settledPorts(), inspection: true };
}

export function intakePorts(mode: 'headless' | 'hosted'): EnginePorts {
  return { ...basePorts(mode === 'headless' ? 'full' : 'none'), ...runQuestionsPort() };
}

export function featureRunPorts(rogoTools: RogoToolAccess): EnginePorts {
  return basePorts(rogoTools);
}

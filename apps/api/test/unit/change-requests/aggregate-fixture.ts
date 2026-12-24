import type { SubmittedStep } from '@rogo/api-schemas';
import { DEVELOPER_DELIVERY } from '@rogo/api-schemas';
import { z } from 'zod';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import { DELIVERY_TREE_EXCLUSION } from '../../../src/change-requests/core/domain/delivery-only-paths.js';
import type {
  UpstreamDelivery,
  UpstreamReads,
} from '../../../src/change-requests/core/domain/prior-output.js';

export const TREE = 'whole-change-tree';
export const PHASES = [
  { id: 'phase-1', phaseNumber: 1 },
  { id: 'phase-2', phaseNumber: 2 },
];
export const PLAN = ['apps/api/test/e2e/first.spec.ts', 'apps/api/test/e2e/second.spec.ts'];
export const DEFERRED = [
  'apps/api/test/e2e/first-deferred.spec.ts',
  'apps/api/test/e2e/second-deferred.spec.ts',
];

const planDeclaration = deliveryContract({
  contractId: 'release_plan@1',
  side: 'doer',
  payloadSchema: z.unknown(),
});
const developerDeclaration = deliveryContract({
  contractId: 'developer@1',
  side: 'doer',
  payloadSchema: z.unknown(),
  extension: DEVELOPER_DELIVERY,
});

export function plan(recordId = 'plan-1', empty = false, specs = PLAN): UpstreamDelivery {
  const payload = nullReleasePlanPayload('minimal');
  const first = payload.phases[0];
  if (first?.steps[0] === undefined) throw new Error('fixture phase missing');
  first.files = [
    { path: 'README.md', status: 'existing' },
    { path: specs[0] ?? '', status: 'new' },
  ];
  first.steps[0].files = ['README.md', specs[0] ?? ''];
  first.steps[0].verifiedBy = { specs: [specs[0] ?? ''] };
  const second = structuredClone(first);
  second.id = 'P2';
  if (second.steps[0] === undefined) throw new Error('fixture second step missing');
  second.files = [{ path: specs[1] ?? '', status: 'new' }];
  second.steps[0].files = [specs[1] ?? ''];
  second.steps[0].verifiedBy = { specs: [specs[1] ?? ''] };
  payload.phases.push(second);
  if (empty) payload.phases = [];
  return {
    recordId,
    output: writeDoerDelivery(
      planDeclaration,
      { summary: 'Plan', payload },
      { identity: { recordId, levelId: 'planner' } },
    ),
  };
}

interface Item {
  kind: 'part';
  id: string;
  outcome: 'clear' | 'flagged' | 'not_checked';
  codes?: string[];
}
function proof(findings: unknown[] = [], items: Item[] = []) {
  return {
    checkId: 'code.requirement-specs',
    describe: 'Named requirement specs',
    mode: 'advisory' as const,
    codes: [],
    findings,
    items,
  };
}

export function report(
  recordId: string,
  phaseId: string | null,
  options: {
    steps?: SubmittedStep[];
    plannerId?: string;
    checks?: ReturnType<typeof proof>[];
    deferred?: string[];
    tree?: string;
  } = {},
): UpstreamDelivery {
  const steps = options.steps ?? [{ step: 'S1', status: 'done' }];
  return {
    recordId,
    output: writeDoerDelivery(
      developerDeclaration,
      {
        summary: 'Delivered work',
        payload: { summary: ['One line'], fileChanges: [], steps },
        extensions: { deferredSpecs: options.deferred ?? [] },
      },
      {
        identity: { recordId, levelId: 'developer', phaseId },
        upstream: [{ level: 'planner', recordId: options.plannerId ?? 'plan-1' }],
        checks: options.checks ?? [proof()],
        delivered: { deliveredTree: options.tree ?? TREE, treeExclusion: DELIVERY_TREE_EXCLUSION },
      },
    ),
  };
}

export function reads(
  phases = [
    report('dev-1', 'phase-1', { deferred: [DEFERRED[0] ?? ''] }),
    report('dev-2', 'phase-2', { deferred: [DEFERRED[1] ?? ''] }),
  ],
  fix: UpstreamDelivery | null = null,
  planners = [plan()],
): UpstreamReads {
  const current = planners.at(-1);
  const sources = [...planners, ...phases, ...(fix === null ? [] : [fix])];
  return {
    levelDoers: new Set(['release_planner', 'developer']),
    deliveries: new Map(current === undefined ? [] : [['release_planner', current]]),
    deliveriesById: new Map(sources.map((source) => [source.recordId, source])),
    aggregate: {
      level: 'developer',
      producer: 'developer',
      phases: phases.map((source, index) => ({
        ...source,
        phaseId: PHASES.at(index)?.id ?? 'missing-phase',
      })),
      fix,
    },
  };
}

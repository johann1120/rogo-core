/* eslint-disable security/detect-non-literal-fs-filename -- synthetic fixture paths are inside its temporary worktree */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Logger } from 'pino';
import { vi } from 'vitest';
import { z } from 'zod';
import type { AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { AcpHeadlessRunner } from '../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpHeadlessRunner.js';
import { SessionToolHttpHost } from '../../src/agent-execution/infrastructure/agents/harnesses/acp/SessionToolHttpHost.js';
import { createHeadlessHost } from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { createCodexLaunchProfile } from '../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { activityTypeDefinition } from '../../src/change-requests/core/activities/activity-types.js';
import { nullDetailedDesignPayload } from '../../src/change-requests/core/activities/detailed-design/null-payload.js';
import { nullReleasePlanPayload } from '../../src/change-requests/core/activities/release-plan/null-payload.js';
import { submissionToPlanFile } from '../../src/change-requests/core/activities/release-plan/renderers.js';
import {
  crDocsDirRel,
  crDocumentsProfileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import { deliveryContract } from '../../src/change-requests/core/doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../src/change-requests/core/doer-reviewer/delivery.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { getPhaseService } from '../../src/change-requests/core/ports/PhaseService.port.js';
import { getPlanFileStore } from '../../src/change-requests/core/ports/PlanFileStore.port.js';
import { ContextGatherer } from '../../src/change-requests/infrastructure/agents/execution/context-gatherer.js';
import { runContractActivity } from '../../src/change-requests/infrastructure/agents/execution/contract-run.js';
import { buildUserMessage } from '../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { PromptResolver } from '../../src/change-requests/infrastructure/agents/execution/prompt-resolver.js';
import { compileDocumentIndexFromFiles } from '../../src/governance/core/document-driven-governance/compile.js';
import {
  buildDocumentProfile,
  renderDocumentsProfile,
} from '../../src/governance/core/document-driven-governance/profile.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { TEST_IDS, type TestHarness } from '../integration/_setup.js';
import { createFakeAcpAgent } from './acp/FakeAcpAgent.js';
import { createCrWithBranch } from './change-requests.js';
import { completionHandoffFor } from './completion-handoff.js';
import { largeCompletionOutput } from './developer-prompt-context.js';

const noop = (): undefined => undefined;

export interface HandoffGrowth {
  nonSelected?: number;
  otherPhaseStatements?: number;
  designNarrative?: number;
  currentStatements?: number;
  producerEvidence?: number;
  ownEvidence?: number;
  governingText?: number;
  obligations?: number;
}

function row(
  changeRequestId: string,
  id: string,
  activityType: string,
  outputData: Record<string, unknown>,
): ActivityRecordRow {
  const now = new Date();
  return {
    id,
    changeRequestId,
    phaseId: null,
    activityType,
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData,
    errorMessage: null,
    correlationId: null,
    startedAt: now,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
  };
}

export async function gatheredDeveloperHandoff(h: TestHarness, growth: HandoffGrowth = {}) {
  const cr = await createCrWithBranch(
    {
      repositoryId: TEST_IDS.repositoryId,
      title: 'Synthetic handoff',
      requirements: 'R1 exact-requirement',
    },
    'fixture',
  );
  const activity = h.store.activities.get('developer');
  const definition = activityTypeDefinition('developer');
  if (activity === undefined || definition === null)
    throw new Error('Developer declaration unavailable');
  h.store.activities.set('developer', {
    ...activity,
    structuredContract: definition.structuredContract ?? null,
    outputShape: definition.outputShape,
    contextRequirements: definition.contextRequirements as unknown as Record<string, unknown>,
  });
  const worktree = await mkdtemp(path.join(tmpdir(), 'developer-handoff-'));
  const docs = path.join(worktree, crDocsDirRel(cr.crNumber, cr.slug));
  await mkdir(docs, { recursive: true });
  const phase = await getPhaseService().create({
    changeRequestId: cr.id,
    phaseNumber: 1,
    phaseName: 'Current phase',
  });
  await getPhaseService().create({
    changeRequestId: cr.id,
    phaseNumber: 2,
    phaseName: 'Dependency phase',
  });
  const payload = nullReleasePlanPayload('minimal');
  const first = payload.phases[0];
  const firstStep = first?.steps[0];
  if (first === undefined || firstStep === undefined) throw new Error('no canned planner step');
  const currentStep = {
    ...firstStep,
    does: ['exact-current-does'],
    doneMeans: [
      'exact-current-done-means',
      ...Array.from({ length: growth.currentStatements ?? 0 }, (_, i) =>
        `current-proof-${String(i)}:`.padEnd(500, 'c'),
      ),
    ],
    verifiedBy: { specs: ['src/change.spec.ts'] },
    verifies: ['R1'],
  };
  const otherStep = {
    ...firstStep,
    does: ['exact-cross-phase-dependency'],
    doneMeans: [
      'exact-cross-phase-proof',
      ...Array.from({ length: growth.otherPhaseStatements ?? 0 }, (_, i) =>
        `other-phase-proof-${String(i)}:`.padEnd(500, 'o'),
      ),
    ],
  };
  const plannerPayload = {
    ...payload,
    phases: [
      { ...first, steps: [currentStep] },
      {
        ...first,
        id: 'P2',
        title: 'Dependency phase',
        after: [{ phaseId: 'P1', why: 'Depends on the current phase.' }],
        steps: [otherStep],
        splitReason: { kind: 'one_run' as const, why: 'The work requires a separate run.' },
      },
    ],
  };
  const producer = largeCompletionOutput(growth.producerEvidence ?? 100);
  const own = largeCompletionOutput(growth.ownEvidence ?? 100);
  const planner = writeDoerDelivery(
    deliveryContract({ contractId: 'release_plan@1', side: 'doer', payloadSchema: z.unknown() }),
    { summary: 'Accepted synthetic plan', payload: plannerPayload },
    {
      identity: { recordId: 'planner-accepted', levelId: 'planner' },
      completion: producer.completion,
    },
  );
  const output = {
    ...planner,
    unselectedPersistence: 'non-selected:'.padEnd(growth.nonSelected ?? 20, 'n'),
  };
  const blockedBase = completionHandoffFor('own', {}).assessment;
  const blocked = {
    ...blockedBase,
    unresolved: blockedBase.unresolved.map((action) => ({
      ...action,
      evidence:
        action.evidence === null
          ? null
          : { ...action.evidence, reason: 'exact-current-completion-blocker' },
    })),
  };
  const ownOutput = {
    shape: 'structured_draft',
    contractId: 'developer@1',
    completion: {
      assessments: [...own.completion.assessments, blocked],
      current: blocked.inputDigest,
      sourceAssessments: [{ source: 'verification' as const, inputDigest: own.completion.current }],
      externalSourceAssessments: [
        {
          source: 'plan' as const,
          recordId: 'unavailable-saved-receipt',
          inputDigest: 'missing-receipt',
        },
      ],
    },
  };
  const detailPayload = {
    ...nullDetailedDesignPayload('minimal', {
      highLevel: null,
      triage: { depth: 'minimal', requiredAnalyses: [] },
    }),
    narrative: 'exact-design-constraint:'.padEnd(growth.designNarrative ?? 60, 'd'),
  };
  const detail = writeDoerDelivery(
    deliveryContract({ contractId: 'detailed_design@1', side: 'doer', payloadSchema: z.unknown() }),
    { summary: 'Accepted synthetic design', payload: detailPayload },
    { identity: { recordId: 'detail-accepted', levelId: 'detailed_design' } },
  );
  h.store.activityRecords.set(
    'detail-accepted',
    row(cr.id, 'detail-accepted', 'detailed_design', detail),
  );
  const upstream = [
    { level: 'detailed_design', recordId: 'detail-accepted' },
    { level: 'planner', recordId: 'planner-accepted' },
  ];
  h.store.activityRecords.set(
    'planner-accepted',
    row(cr.id, 'planner-accepted', 'release_planner', output),
  );
  h.store.activityRecords.set('own', {
    ...row(cr.id, 'own', 'developer', ownOutput),
    phaseId: phase.id,
    status: 'running',
    inputData: { upstream, stepKey: 'phase-1--developer/cycle-1' },
  });
  const plan = submissionToPlanFile({
    crNumber: cr.crNumber,
    crSlug: cr.slug,
    crTitle: cr.title,
    payload: plannerPayload,
  });
  await getPlanFileStore().write(worktree, docs, plan, cr.id);
  await writeFile(path.join(docs, 'requirements.md'), '# Requirements\nR1 exact-requirement');
  await writeFile(path.join(docs, 'plan.yaml'), 'Retained source is read through the plan owner.');
  await writeFile(path.join(docs, 'phase-plan.md'), '# Phase\nCurrent phase');
  const controlPath = '_rogo/standards/handoff.md';
  const obligationLines = Array.from(
    { length: growth.obligations ?? 0 },
    (_, i) =>
      `${String(i + 2)}. [must] **Independent obligation ${String(i)}.** exact-obligation-${String(i)}: ${'required '.repeat(12)}`,
  ).join('\n');
  const control = `---\nid: std.handoff\ntitle: Handoff obligations\ndescription: Synthetic governing text\nkind: standard\nstatus: active\nconcerns: [testing]\nactivities:\n  developer: Follow exact-governing-instruction.\n  coder: Follow exact-governing-instruction.\nseverity: blocking\ndelivery: inline\n---\n\n## Summary\n\nexact-governing-summary\n\n## Conventions\n\n1. [must] **Exact required obligation.** exact-obligation-sentinel\n${obligationLines}\n\n## Context\n\n${'governing-context:'.padEnd(growth.governingText ?? 30, 'g')}\n`;
  const index = await compileDocumentIndexFromFiles([controlPath], () => Promise.resolve(control));
  if (index.documents.length !== 1)
    throw new Error(`control fixture did not compile: ${index.warnings.join('; ')}`);
  const profile = buildDocumentProfile(
    index,
    [{ type: 'developer', role: 'coder', concerns: ['testing'] }],
    {
      areas: null,
      changedPaths: null,
      requestKind: null,
      rigor: null,
    },
  );
  await mkdir(path.join(worktree, '_rogo/standards'), { recursive: true });
  await writeFile(path.join(worktree, controlPath), control);
  await writeFile(
    path.join(worktree, crDocumentsProfileRel(cr.crNumber, cr.slug)),
    renderDocumentsProfile(profile),
  );
  await writeFile(path.join(worktree, 'package.json'), '{"name":"synthetic-handoff","scripts":{}}');
  const resolve = vi.spyOn(getGitService(), 'resolveWorktreePath').mockResolvedValue(worktree);
  const context = await new ContextGatherer().gather({
    correlationId: 'handoff',
    activityType: 'developer',
    activityRecordId: 'own',
    changeRequestId: cr.id,
    phaseId: phase.id,
    stepKey: 'phase-1--developer/cycle-1',
    upstream,
    priorComments: ['exact-current-review-correction'],
    agentConfig: agentConfigFromProfile('headless-codex-gpt-6-1-sol', {
      id: 'fixture-agent',
      name: 'Fixture Codex',
      type: 'model',
    }),
  });
  resolve.mockRestore();
  // Additional exact instruction sources are separate mandatory sections, not upstream summaries.
  const withInstructions: AgentContext = {
    ...context,
    personAnswers: 'exact-person-instruction',
    redoInstructions: { number: 1, from: 'owner', text: 'exact-redo-instruction' },
    passedDown: 'exact-passed-down-condition',
  };
  return {
    context: withInstructions,
    output,
    detail,
    ownOutput,
    plan,
    cr,
    worktree,
    cleanup: async () => {
      await rm(worktree, { recursive: true, force: true });
    },
  };
}

/** Real gather/engine/host/ACP paths, with only ports and the spawned process faked. */
export async function driveDeveloperHandoff(context: AgentContext) {
  const quiet = { info: noop, warn: noop, error: noop, debug: noop } as unknown as Logger;
  const server = new SessionToolHttpHost(quiet);
  await server.start();
  const fake = createFakeAcpAgent({ script: [[{ kind: 'end', stopReason: 'end_turn' }]] });
  const codex = createCodexLaunchProfile({
    dataDir: context.worktreePath,
    codexPath: () => '/fake-codex',
  });
  const profile = {
    ...codex,
    command: () => 'fake-codex',
    recordedSession: () => Promise.resolve(null),
    planUsage: () => Promise.resolve(null),
  };
  const runner = new AcpHeadlessRunner(
    {
      profile,
      ownsModelAccess: true,
      routes: {
        route: () => Promise.reject(new Error('subscription profile must not resolve a route')),
        entryById: () => Promise.resolve(null),
      },
      host: server,
      dataDir: context.worktreePath,
      spawn: () => fake.spawn(),
    },
    quiet,
  );
  const system = await new PromptResolver(
    path.resolve(import.meta.dirname, '../../../../_docs/prompts'),
  ).resolve('developer', context);
  const user = buildUserMessage(context);
  const host = createHeadlessHost(
    runner,
    {
      prompt: user,
      systemPromptAppend: system,
      cwd: context.worktreePath,
      model: 'gpt-6.1-sol',
      effort: 'low',
      authMode: 'subscription',
      permissionMode: 'bypassPermissions',
      maxTurns: 10,
    },
    undefined,
    undefined,
    { maxRejectedSubmits: 0, maxFollowUps: 0 },
  );
  try {
    const outcome = await runContractActivity(context, host, 'fixture-agent');
    return {
      outcome,
      prompts: [...fake.prompts],
      system,
      user,
      schemaBytes: host.outputSchemaBytes(),
    };
  } catch (error) {
    return {
      error,
      prompts: [...fake.prompts],
      system,
      user,
      schemaBytes: host.outputSchemaBytes(),
    };
  } finally {
    await server.close();
  }
}

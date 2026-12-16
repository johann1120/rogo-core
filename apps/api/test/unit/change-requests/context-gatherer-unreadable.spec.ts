/* eslint-disable security/detect-non-literal-fs-filename */
// A context read that fails is not read as "nothing there" in silence (run-logging 5.3): a stage
// folder that is not there is no documents, quietly; one that cannot be read is no documents too,
// as before, with a warn line carrying `err`; a plan that cannot be read leaves the phase without
// its steps, as before, with a warn line carrying `err`. The real ContextGatherer over a real
// worktree folder; the lines are read off the base logger's own stream.

import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfig } from '../../../src/agent-execution/core/domain/agent.js';
import { crDocsDirRel } from '../../../src/change-requests/core/deliverables/index.js';
import { getPhaseService } from '../../../src/change-requests/core/ports/PhaseService.port.js';
import { getPlanFileStore } from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import { ContextGatherer } from '../../../src/change-requests/infrastructure/agents/execution/context-gatherer.js';
import { getLogger } from '../../../src/logger.js';
import { getGitService } from '../../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

type Line = Record<string, unknown>;

const STUB_CONFIG: AgentConfig = {
  id: 'agent-stub',
  name: 'stub',
  type: 'null',
  mode: null,
  harness: 'none',
  effort: null,
  model: null,
  modelEntryId: null,
  fallbackEntryIds: [],
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: null,
  authMode: null,
  contextWindow: null,
  parameters: {},
};

const base = getLogger() as unknown as Record<symbol, unknown>;
const logger = getLogger();
let original: unknown;
let level: string;
let lines: Line[];

const named = (msg: string): Line[] => lines.filter((line) => line['msg'] === msg);
const errOf = (line: Line | undefined): { message?: string; code?: string } | undefined =>
  line?.['err'] as { message?: string; code?: string } | undefined;

describe('the context gatherer says why a read came back empty', () => {
  let harness: TestHarness;
  let worktree: string;
  let crId: string;
  let docsDir: string;

  beforeEach(async () => {
    harness = buildTestApp();
    worktree = await mkdtemp(path.join(tmpdir(), 'rogo-gatherer-'));
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
      'tester',
    );
    crId = cr.id;
    docsDir = path.join(worktree, crDocsDirRel(cr.crNumber, cr.slug));
    await mkdir(docsDir, { recursive: true });
    vi.spyOn(getGitService(), 'resolveWorktreePath').mockResolvedValue(worktree);
    lines = [];
    original = base[pino.symbols.streamSym];
    level = logger.level;
    logger.level = 'debug';
    base[pino.symbols.streamSym] = {
      write: (chunk: string) => {
        lines.push(JSON.parse(chunk) as Line);
      },
    };
  });
  afterEach(async () => {
    base[pino.symbols.streamSym] = original;
    logger.level = level;
    vi.restoreAllMocks();
    resetAllPorts();
    // The folder a test locked is opened again so it can be removed; most tests made none.
    await chmod(path.join(docsDir, 'assessment'), 0o755).catch((error: unknown) => {
      if ((error as { code?: unknown }).code !== 'ENOENT') throw error;
    });
    await rm(worktree, { recursive: true, force: true });
  });

  function declare(activityType: string, contextRequirements: unknown[]): void {
    const activity = harness.store.activities.get(activityType);
    if (activity === undefined) throw new Error(`${activityType} missing`);
    harness.store.activities.set(activityType, {
      ...activity,
      contextRequirements: contextRequirements as unknown as Record<string, unknown>,
    });
  }

  const gather = (activityType: string, phaseId?: string) =>
    new ContextGatherer().gather({
      correlationId: 'corr-1',
      activityType,
      changeRequestId: crId,
      activityRecordId: 'record-1',
      stepKey: 'step-1/cycle-1',
      ...(phaseId !== undefined && { phaseId }),
      agentConfig: STUB_CONFIG,
    });

  it('no assessment folder: no documents, and no line', async () => {
    declare('solution_architect', [{ kind: 'assessment_docs' }]);
    const context = await gather('solution_architect');
    expect(context.files.assessmentDocs).toEqual([]);
    expect(named('context.stage_docs_unreadable')).toEqual([]);
  });

  it('an assessment folder that cannot be read: old — [] in silence; new — [] and a warn with err', async () => {
    declare('solution_architect', [{ kind: 'assessment_docs' }]);
    const folder = path.join(docsDir, 'assessment');
    await mkdir(folder);
    await chmod(folder, 0o000);
    const context = await gather('solution_architect');
    expect(context.files.assessmentDocs).toEqual([]);
    const [line] = named('context.stage_docs_unreadable');
    expect(line).toMatchObject({ level: 'warn', stage: 'assessment' });
    expect(errOf(line)?.code).toBe('EACCES');
  });

  it('a plan that cannot be read: old — no planned steps in silence; new — the same, and a warn with err', async () => {
    declare('developer', [{ kind: 'source_files_in_phase' }]);
    const phase = await getPhaseService().create({
      changeRequestId: crId,
      phaseNumber: 1,
      phaseName: 'Phase one',
    });
    vi.spyOn(getPlanFileStore(), 'read').mockRejectedValue(
      Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }),
    );
    const context = await gather('developer', phase.id);
    expect(context.phase?.steps).toEqual([]);
    const [line] = named('context.plan_phase_unreadable');
    expect(line).toMatchObject({ level: 'warn', phaseNumber: 1 });
    expect(errOf(line)?.message).toBe('EIO: i/o error, read');
  });
});

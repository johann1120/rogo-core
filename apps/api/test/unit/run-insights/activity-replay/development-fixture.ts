import { randomUUID } from 'node:crypto';
import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { SEED_AGENTS, seedAgentFields } from '../../../../prisma/seed-agents.js';
import { CATALOG_AGENT_IDS } from '../../../../src/agent-execution/core/assignments/global-default-policy.js';
import { DEAD_ACTIVITY_TYPES } from '../../../../src/change-requests/core/activities/dead-levels/definitions.js';
import { designTriage } from '../../../../src/change-requests/core/activities/design-triage/definition.js';
import { attemptStartSchema } from '../../../../src/run-insights/core/activity-replay/attempt-start.js';
import { captureWorkspace } from '../../../../src/shared/infrastructure/git/workspace.js';
import { replayFixture } from './database-fixture.js';

export async function developmentFixture(
  options: { codex?: boolean; rogoLink?: string } = {},
  fs: typeof disk = disk,
) {
  return attemptStartSchema.parse(await developmentFacts(options, fs));
}

export async function developmentFacts(
  options: {
    codex?: boolean;
    rogoLink?: string;
    activity?: typeof designTriage;
    requirement?: string;
    testScript?: string;
  },
  fs: typeof disk = disk,
) {
  const { start, parents } = replayFixture(options.requirement);
  const { agent, execution } = developmentAgent(options.codex);
  const intake = DEAD_ACTIVITY_TYPES.find((a) => a.type === 'request_intake');
  if (!intake) throw new Error('Missing intake definition');
  const prior = {
    activityType: intake.type,
    status: 'success',
    completedAt: start.cutoff,
    outputData: {
      submitted: {
        requirements: [{ id: 'R1', text: options.requirement ?? 'original input' }],
        areas: [],
      },
    },
  };

  const {
    type: activityType,
    displayName,
    mode,
    role,
    outputShape,
    contextRequirements,
    structuredContract,
  } = options.activity ?? designTriage;
  const source = await fs.mkdtemp(path.join(tmpdir(), 'activity-sample-'));
  try {
    const git = simpleGit(source).env({ PATH: process.env['PATH'] ?? '/usr/bin', HOME: source });
    await git.init(['-b', 'feature/demo']);
    await git.addConfig('user.name', 'Fixture');
    await git.addConfig('user.email', 'fixture@example.com');
    await fs.writeFile(path.join(source, 'README.md'), '# Sample repository\n');
    await fs.writeFile(path.join(source, '.gitignore'), '_rogo/change-requests/\n');
    if (options.testScript)
      await fs.writeFile(
        path.join(source, 'package.json'),
        JSON.stringify({
          name: 'sample-repo',
          private: true,
          scripts: { test: options.testScript },
        }),
      );
    if (options.rogoLink) await fs.symlink(options.rogoLink, path.join(source, '_rogo'), 'dir');
    await git.add('.');
    await git.commit('Sample');
    const workspace = await captureWorkspace(source);
    const record = randomUUID();
    return {
      ...start,
      attempts: start.attempts.map((a) => ({ ...a, ...prior })),
      record,
      attempt: 1,
      head: workspace.head,
      workspace,
      input: {
        correlationId: randomUUID(),
        changeRequestId: start.cr,
        recordId: record,
        attempt: 1,
        activityType,
      },
      execution,
      parents: {
        ...parents,
        request: { ...parents.request, featureBranchName: workspace.branch },
        activityRecords: parents.activityRecords.map((a) => ({ ...a, ...prior })),
        activities: [
          {
            activityType: intake.type,
            displayName: intake.displayName,
            mode: intake.mode,
            role: intake.role,
            outputShape: intake.outputShape,
            isActive: false,
          },
          {
            activityType,
            displayName,
            promptTemplatePath: `_docs/prompts/${activityType}.md`,
            mode,
            role,
            outputShape,
            contextRequirements,
            structuredContract,
          },
        ],
        agents: [...parents.agents, agent],
      },
    };
  } finally {
    await fs.rm(source, { recursive: true, force: true });
  }
}

export function developmentAgent(codex = false) {
  const seed = SEED_AGENTS.find(
    (a) => a.id === (codex ? CATALOG_AGENT_IDS.gptChain : CATALOG_AGENT_IDS.claudeChain),
  );
  if (!seed) throw new Error('Missing headless seed');
  const fields = seedAgentFields(seed);
  return {
    execution: {
      agentId: seed.id,
      harness: fields.harness,
      mode: fields.mode,
      model: fields.model,
      effort: fields.effort,
      family: seed.family,
    },
    agent: {
      id: seed.id,
      type: seed.type,
      family: seed.family,
      configuration: seed.configuration,
      ...fields,
    },
  };
}

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionToolContext } from '../../src/agent-execution/core/ports/session-tools.js';
import { countInputCharacters } from '../../src/agent-execution/infrastructure/agents/harnesses/acp/prompt-input.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import type { UpstreamReads } from '../../src/change-requests/core/domain/prior-output.js';
import { unwrapPriorOutput } from '../../src/change-requests/core/domain/prior-output.js';
import { runReadsPorts } from '../../src/change-requests/core/scope/run-reads.js';
import { buildUserMessage } from '../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { runToolTable } from '../../src/infrastructure/run-tools.js';
import { driveDeveloperHandoff, gatheredDeveloperHandoff } from '../_helpers/developer-handoff.js';
import { developerContext, largeCompletionOutput } from '../_helpers/developer-prompt-context.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

const toolContext: SessionToolContext = {
  callId: 'read',
  emitEvent: (): undefined => undefined,
  awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
};
function record(
  changeRequestId: string,
  id: string,
  outputData: Record<string, unknown>,
): ActivityRecordRow {
  const now = new Date();
  return {
    id,
    changeRequestId,
    phaseId: null,
    activityType: 'release_planner',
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

describe('Developer prompt context and accepted-source reads', () => {
  let h: TestHarness;
  beforeEach(() => {
    h = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('retrieves omitted original values beyond the first page through the real run-tool binding', async () => {
    const cr = await seedChangeRequest(h);
    const output = largeCompletionOutput(90_000);
    output.payload.rationale = `${'source-detail '.repeat(10_000)}last-page-design-constraint`;
    const accepted = record(cr.id, 'accepted', output);
    const newer = record(cr.id, 'newer', {
      ...output,
      payload: { rationale: 'unrelated newer revision' },
    });
    h.store.activityRecords.set(accepted.id, accepted);
    h.store.activityRecords.set(newer.id, newer);
    h.store.activityRecords.set('own', {
      ...record(cr.id, 'own', {}),
      activityType: 'developer',
      status: 'running',
    });
    const upstream: UpstreamReads = {
      levelDoers: new Set(['release_planner']),
      deliveries: new Map([['release_planner', { recordId: accepted.id, output }]]),
    };
    const prompt = buildUserMessage(
      developerContext({
        upstreamRead: upstream,
        priorOutputs: { release_planner: unwrapPriorOutput(output) },
        passedDown: 'exact-review-correction',
        redoInstructions: { number: 1, from: 'owner', text: 'exact-redo-instruction' },
        reviewComments: ['exact-current-review'],
      }),
    );
    expect(prompt).toContain('id: "accepted"');
    expect(prompt).not.toContain('id: "newer"');
    expect(prompt).not.toContain('last-page-design-constraint');
    for (const exact of [
      'exact-review-correction',
      'exact-redo-instruction',
      'exact-current-review',
    ])
      expect(prompt).toContain(exact);
    const reads = runReadsPorts().runReads({
      changeRequestId: cr.id,
      activityRecordId: 'own',
      activityType: 'developer',
      worktreePath: '/wt',
      phaseId: null,
      gateContext: {},
      upstream: { reads: upstream, recorded: [] },
    });
    const [tool] = runToolTable().bind(['cr_record'], {
      crRecord: reads.crPart,
      responseLimit: { serializedResultChars: 5000 },
    });
    if (tool === undefined) throw new Error('cr_record not mounted');
    const before = JSON.stringify(output);
    let page: string | undefined;
    let joined = '';
    let pages = 0;
    do {
      const result = (await tool.handler(
        { part: 'record', id: 'accepted', ...(page === undefined ? {} : { page }) },
        toolContext,
      )) as { paged: boolean; text: string; next: string | null };
      expect(result.paged).toBe(true);
      if (pages === 0) expect(result.text).not.toContain('last-page-design-constraint');
      joined += result.text;
      page = result.next ?? undefined;
      pages++;
      expect(pages).toBeLessThan(500);
    } while (page !== undefined);
    expect(pages).toBeGreaterThan(1);
    expect(joined).toContain('last-page-design-constraint');
    expect(joined).toContain('historical-proof:');
    expect(JSON.parse(joined)).toMatchObject({
      id: 'accepted',
      outputData: { payload: output.payload },
    });
    expect(JSON.stringify(output)).toBe(before);
    await expect(tool.handler({ part: 'record', id: 'newer' }, toolContext)).rejects.toThrow(
      /not one of this run/,
    );
    await expect(reads.crPart('design')).rejects.toThrow(/upstream holds no/);
  });

  it('fails explicitly when a reduced source lacks its exact identity', () => {
    expect(() =>
      buildUserMessage(
        developerContext({
          priorOutputs: { release_planner: { payload: { steps: [] } } },
          upstreamRead: { levelDoers: new Set(), deliveries: new Map() },
        }),
      ),
    ).toThrow(/source identities unavailable/);
  });
});

describe('complete Developer handoff through the real gatherer, host and Codex ACP send', () => {
  let h: TestHarness;
  beforeEach(() => {
    h = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('sends a CR-16-sized producer record as a concise complete input, preserving all mandatory context', async () => {
    const fixture = await gatheredDeveloperHandoff(h, { producerEvidence: 1_960_000 });
    try {
      const before = JSON.stringify(fixture.output);
      const run = await driveDeveloperHandoff(fixture.context);
      expect(run).not.toHaveProperty('error');
      expect(run.prompts).toHaveLength(1);
      const text = run.prompts[0] ?? '';
      for (const exact of [
        'exact-current-does',
        'exact-current-done-means',
        'src/change.spec.ts',
        'exact-governing-instruction',
        'exact-obligation-sentinel',
        'exact-current-review-correction',
        'exact-person-instruction',
        'exact-redo-instruction',
        'exact-passed-down-condition',
      ])
        expect(text).toContain(exact);
      expect(text).toContain('## Output schema');
      expect(text).toContain(run.system);
      expect(text).toContain(run.user);
      expect(text).toContain('planner-accepted');
      expect(text).toContain('Completion eligible');
      expect(text).toContain('Completion blocked');
      expect(text).toContain('exact-current-completion-blocker');
      expect(text).toContain('Plan proof is unavailable');
      expect(text).not.toContain('historical-proof:');
      expect(text).not.toContain('exact-cross-phase-dependency');
      expect(countInputCharacters(text)).toBeLessThan(1_048_576);
      expect(countInputCharacters(text)).toBeLessThan(150_000);
      expect(JSON.stringify(fixture.output)).toBe(before);
      // The unchanged shared renderer's full-record/default-completion path is a reference
      // measurement, not a claim about a historical customer's exact prompt bytes.
      const unprojectedUser = buildUserMessage({
        ...fixture.context,
        activityType: 'unprojected-reference',
      });
      expect(text.endsWith(run.user)).toBe(true);
      const unprojectedFinal = text.slice(0, text.length - run.user.length) + unprojectedUser;
      expect(countInputCharacters(unprojectedFinal)).toBeGreaterThan(1_048_576);
      process.stdout.write(
        `developer-handoff-measurement ${JSON.stringify({
          storedBytes: Buffer.byteLength(before),
          storedCharacters: countInputCharacters(before),
          userBytes: Buffer.byteLength(run.user),
          userCharacters: countInputCharacters(run.user),
          finalBytes: Buffer.byteLength(text),
          finalCharacters: countInputCharacters(text),
          schemaBytes: run.schemaBytes,
          unprojectedReferenceFinalBytes: Buffer.byteLength(unprojectedFinal),
          unprojectedReferenceFinalCharacters: countInputCharacters(unprojectedFinal),
        })}\n`,
      );
    } finally {
      await fixture.cleanup();
    }
  });

  it.each([
    { name: 'non-selected fields', growth: { nonSelected: 2_000_000 }, inlineGrowth: false },
    {
      name: 'nested other-phase plan data',
      growth: { otherPhaseStatements: 2400 },
      inlineGrowth: false,
    },
    { name: 'accepted design narrative', growth: { designNarrative: 60_000 }, inlineGrowth: false },
    {
      name: 'selected producer assessments',
      growth: { producerEvidence: 1_960_000 },
      inlineGrowth: false,
    },
    { name: 'own-attempt saved receipt', growth: { ownEvidence: 1_960_000 }, inlineGrowth: false },
    { name: 'governing document body', growth: { governingText: 60_000 }, inlineGrowth: true },
    { name: 'applicable obligations', growth: { obligations: 160 }, inlineGrowth: true },
    {
      name: 'selected current instructions',
      growth: { currentStatements: 300 },
      inlineGrowth: true,
    },
  ])('measures the complete input when $name grows independently', async ({
    name,
    growth,
    inlineGrowth,
  }) => {
    const baseline = await gatheredDeveloperHandoff(h);
    try {
      const first = await driveDeveloperHandoff(baseline.context);
      expect(first).not.toHaveProperty('error');
      expect(first.prompts).toHaveLength(1);
      const baselineCharacters = countInputCharacters(first.prompts[0] ?? '');
      const grown = await gatheredDeveloperHandoff(h, growth);
      try {
        const before = JSON.stringify(grown.output);
        const beforeOwn = JSON.stringify(grown.ownOutput);
        const run = await driveDeveloperHandoff(grown.context);
        expect(run).not.toHaveProperty('error');
        expect(run.prompts).toHaveLength(1);
        const text = run.prompts[0] ?? '';
        const characters = countInputCharacters(text);
        if (inlineGrowth) expect(characters).toBeGreaterThan(baselineCharacters);
        else expect(characters).toBe(baselineCharacters);
        expect(characters).toBeLessThan(400_000);
        expect(characters).toBeLessThan(1_048_576);
        for (const exact of [
          'exact-current-does',
          'exact-current-done-means',
          'exact-obligation-sentinel',
          'exact-governing-instruction',
          'exact-current-completion-blocker',
          'Plan proof is unavailable',
        ])
          expect(text).toContain(exact);
        if ('governingText' in growth)
          expect(text).toContain('governing-context:'.padEnd(60_000, 'g'));
        if ('obligations' in growth) expect(text).toContain('exact-obligation-159:');
        if ('currentStatements' in growth)
          expect(text).toContain('current-proof-299:'.padEnd(500, 'c'));
        expect(text).not.toContain('historical-proof:');
        expect(JSON.stringify(grown.output)).toBe(before);
        expect(JSON.stringify(grown.ownOutput)).toBe(beforeOwn);
        const upstream = grown.context.upstreamRead;
        if (upstream === undefined) throw new Error('gatherer omitted accepted reads');
        const reads = runReadsPorts().runReads({
          changeRequestId: grown.cr.id,
          activityRecordId: 'own',
          activityType: 'developer',
          worktreePath: grown.worktree,
          phaseId: grown.context.phase?.phaseId ?? null,
          planPhaseId: 'P1',
          gateContext: {},
          upstream: { reads: upstream, recorded: grown.context.upstream ?? [] },
        });
        await expect(reads.crPart('plan', 'P2.S1')).resolves.toMatchObject({
          value: { does: ['exact-cross-phase-dependency'] },
        });
        await expect(reads.crPart('detailed_design', 'narrative _lead')).resolves.toMatchObject({
          value: 'exact-design-constraint:'.padEnd(growth.designNarrative ?? 60, 'd'),
        });
        process.stdout.write(
          `developer-handoff-growth ${JSON.stringify({
            name,
            baselineCharacters,
            finalCharacters: characters,
            finalBytes: Buffer.byteLength(text),
            userBytes: Buffer.byteLength(run.user),
            userCharacters: countInputCharacters(run.user),
          })}\n`,
        );
      } finally {
        await grown.cleanup();
      }
    } finally {
      await baseline.cleanup();
    }
  });

  it('keeps a combined large design, plan, completion and governance handoff below its regression ceiling', async () => {
    const fixture = await gatheredDeveloperHandoff(h, {
      producerEvidence: 1_960_000,
      ownEvidence: 1_960_000,
      designNarrative: 60_000,
      otherPhaseStatements: 400,
      currentStatements: 300,
      governingText: 60_000,
      obligations: 160,
      nonSelected: 200_000,
    });
    try {
      const run = await driveDeveloperHandoff(fixture.context);
      expect(run).not.toHaveProperty('error');
      expect(run.prompts).toHaveLength(1);
      const text = run.prompts[0] ?? '';
      expect(countInputCharacters(text)).toBeLessThan(400_000);
      for (const exact of [
        'exact-current-does',
        'exact-current-completion-blocker',
        'Plan proof is unavailable',
        'current-proof-299:'.padEnd(500, 'c'),
        'exact-obligation-159:',
        'governing-context:'.padEnd(60_000, 'g'),
      ])
        expect(text).toContain(exact);
      expect(text).not.toContain('historical-proof:');
      expect(text).not.toContain('other-phase-proof-399:');
      expect(text).not.toContain('exact-design-constraint:');
      process.stdout.write(
        `developer-handoff-combined ${JSON.stringify({
          finalBytes: Buffer.byteLength(text),
          finalCharacters: countInputCharacters(text),
          userBytes: Buffer.byteLength(run.user),
          userCharacters: countInputCharacters(run.user),
        })}\n`,
      );
    } finally {
      await fixture.cleanup();
    }
  });

  it('diagnoses essential-only overflow before a prompt RPC without removing a required instruction', async () => {
    const fixture = await gatheredDeveloperHandoff(h, { currentStatements: 2400 });
    try {
      const required = 'current-proof-2399:'.padEnd(500, 'c');
      const run = await driveDeveloperHandoff(fixture.context);
      expect(run.prompts).toEqual([]);
      expect(run.user).toContain(required);
      expect(countInputCharacters(run.user)).toBeGreaterThan(1_048_576);
      expect(run).toHaveProperty('error');
      expect(run.error).toMatchObject({ errorClass: 'bad_request' });
      expect(String(run.error)).toContain('Required instructions must not be truncated');
      process.stdout.write(
        `developer-handoff-overflow ${JSON.stringify({ userCharacters: countInputCharacters(run.user), promptRpcs: run.prompts.length })}\n`,
      );
    } finally {
      await fixture.cleanup();
    }
  });
});

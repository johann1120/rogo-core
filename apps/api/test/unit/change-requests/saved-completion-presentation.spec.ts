import { renderSavedCompletion, savedCompletionOf } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { renderCodeReviewDocs } from '../../../src/change-requests/core/activities/code-review/renderers.js';
import { renderCrReviewDocs } from '../../../src/change-requests/core/activities/cr-reviewer/renderers.js';
import { renderDesignReviewDocs } from '../../../src/change-requests/core/activities/design-review/renderers.js';
import { renderPlanReviewDocs } from '../../../src/change-requests/core/activities/plan-review/renderers.js';
import {
  savedCompletionForRecord,
  savedCompletionForRun,
} from '../../../src/change-requests/core/completion/saved-read.js';
import type { ICrAttempts } from '../../../src/change-requests/core/ports/CrStore.port.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { RecordViewBuilder } from '../../../src/run-insights/core/run-analysis/checks/view-builder.js';
import { attemptEvidence } from '../../../src/run-insights/core/run-audit/checks/reads.js';
import { jsonPart } from '../../../src/run-insights/core/run-record/domain/part.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { completionHandoffFor } from '../../_helpers/completion-handoff.js';
import {
  developerContext,
  largeCompletionOutput,
} from '../../_helpers/developer-prompt-context.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import { attemptOf } from '../../fixtures/run-records/views.js';

const assessment = completionHandoffFor('producer', {}).assessment;
const part = {
  assessments: [assessment],
  current: assessment.inputDigest,
  sourceAssessments: [{ source: 'verification' as const, inputDigest: assessment.inputDigest }],
};
const output = {
  shape: 'structured',
  contractId: 'code_review@1',
  identity: { side: 'reviewer' },
  decision: 'approved',
  payload: { verdict: 'approve' },
  completion: part,
};
const view = savedCompletionOf(output);
const common = { crNumber: 7, crSlug: 'saved', crTitle: 'Read saved completion', completion: view };

const proof = (role: string, outputData: unknown) => ({
  role,
  part: jsonPart('attempt', { record: { outputData } }),
});

describe('saved completion presentations', () => {
  it('shows accepted submission, approved review and blocked transition in every review document', () => {
    const docs = [
      ...renderCodeReviewDocs({
        ...common,
        payload: {
          verdict: 'approve',
          findings: [],
          suppressedNitCount: 0,
          summary: ['Domain review approved'],
          upstreamConformance: [],
          documentConformance: [],
        },
        kept: [],
        dropped: [],
      }),
      ...renderCrReviewDocs({
        ...common,
        payload: {
          decision: 'approved',
          issues: [],
          comments: ['Domain review approved'],
          upstreamConformance: [],
        },
      }),
      ...renderDesignReviewDocs({
        ...common,
        payload: {
          verdict: 'approve',
          revisionId: 1,
          comments: [],
          conditions: [],
          mustAnswer: [],
          upstreamConformance: [],
          documentConformance: [],
        },
      }),
      ...renderPlanReviewDocs({
        ...common,
        payload: {
          verdict: 'approve',
          comments: [],
          acceptedOutOfScope: [],
          upstreamConformance: [],
          documentConformance: [],
        },
      }),
    ];
    for (const doc of docs) {
      expect(doc.content).toContain(renderSavedCompletion(view));
      expect(doc.content).toContain(
        'Submission accepted.\nReview approved.\nCompletion blocked for finishing this attempt.',
      );
      expect(doc.content).toContain('No domain findings.');
      expect(doc.content).not.toContain('nothing the');
    }
  });
  it('uses the same projection in a prompt without changing the transition or granting paths', () => {
    const context = {
      activityType: 'fixture',
      changeRequestNumber: 7,
      changeRequestSlug: 'saved',
      documents: null,
      decisionMemory: [],
      files: {},
      priorOutputs: {},
      stepParameters: {},
      reviewComments: [],
      savedCompletion: [{ label: 'Producer record producer', view }],
    } as unknown as AgentContext;
    const section = userMessageSections(context).find((entry) => entry.name === 'saved_completion');
    expect(section?.text).toContain(renderSavedCompletion(view));
    expect(section?.text).toContain('Diagnostic paths grant no editing authority.');
    expect(section?.text).not.toContain('Completion eligible for delivery approval');
  });
  it('extends audit evidence text while preserving its role and attempt identity', () => {
    const attempt = attemptOf({ activityType: 'fixture', outputData: output });
    expect(attemptEvidence(attempt, 'Existing audit evidence')).toEqual({
      role: `attempts/${attempt.key}`,
      attempt: attempt.key,
      note: `Existing audit evidence\n\n${renderSavedCompletion(view)}`,
    });
    expect(
      attemptEvidence(attemptOf({ activityType: 'fixture', outputData: {} }), 'Legacy'),
    ).toMatchObject({ note: 'Legacy' });
  });
  it('loads only explicit source-reference ids and refuses foreign or changed receipts', async () => {
    const external = {
      ...output,
      completion: {
        assessments: [],
        externalSourceAssessments: [
          {
            source: 'verification' as const,
            recordId: 'proof',
            inputDigest: assessment.inputDigest,
          },
        ],
      },
    };
    const get = vi
      .fn()
      .mockResolvedValue({ id: 'proof', changeRequestId: 'cr', outputData: output });
    const reader = { get } as Pick<ICrAttempts, 'get'>;
    const saved = await savedCompletionForRecord(
      { changeRequestId: 'cr', outputData: external },
      reader,
    );
    expect(saved.sources[0]).toMatchObject({ outcome: 'external', assessment });
    expect(get.mock.calls).toEqual([['proof']]);
    get.mockResolvedValue({ id: 'proof', changeRequestId: 'foreign', outputData: output });
    expect(
      (await savedCompletionForRecord({ changeRequestId: 'cr', outputData: external }, reader))
        .sources[0]?.outcome,
    ).toBe('unavailable');
    get.mockResolvedValue({
      id: 'proof',
      changeRequestId: 'cr',
      outputData: {
        ...output,
        completion: {
          assessments: [{ ...assessment, inputDigest: 'changed' }],
          sourceAssessments: [{ source: 'verification', inputDigest: 'changed' }],
        },
      },
    });
    expect(
      (await savedCompletionForRecord({ changeRequestId: 'cr', outputData: external }, reader))
        .sources[0]?.outcome,
    ).toBe('unavailable');
    get.mockRejectedValue(new Error('archived source unavailable'));
    expect(
      (await savedCompletionForRecord({ changeRequestId: 'cr', outputData: external }, reader))
        .sources[0]?.outcome,
    ).toBe('unavailable');
  });
  it('resolves sealed audit proof by both explicit record id and source digest despite a newer other snapshot', async () => {
    const store = new InMemoryRunRecordStore();
    const external = {
      ...output,
      completion: {
        assessments: [],
        externalSourceAssessments: [
          { source: 'verification', recordId: 'proof', inputDigest: assessment.inputDigest },
        ],
      },
    };
    const otherAssessment = {
      ...assessment,
      inputDigest: 'other-receipt',
      eligible: true,
      unresolved: [],
    };
    const changed = {
      ...output,
      completion: {
        assessments: [otherAssessment],
        sourceAssessments: [{ source: 'verification', inputDigest: otherAssessment.inputDigest }],
      },
    };
    const { recordId } = await writeFixtureRecord(store, {
      customerId: 'customer',
      attempts: [{ id: 'review', activityType: 'fixture', extra: { outputData: external } }],
      parts: [proof('attempts/proof#1', output), proof('attempts/proof#2', changed)],
    });
    const record = await new RecordViewBuilder(store).build(recordId);
    const attempt = record?.attempts.find((entry) => entry.activityRecordId === 'review');
    if (attempt === undefined) throw new Error('review missing');
    expect(attemptEvidence(attempt).note).toContain(
      'Completion blocked for finishing this attempt.',
    );
    expect(attemptEvidence(attempt).note).not.toContain('proof is unavailable');
    // No captured target is a truthful unavailable read, never an eligible replacement.
    expect(attemptEvidence({ ...attempt, completionReferences: new Map() }).note).toContain(
      'Verification proof is unavailable',
    );
  });
  it.each([
    'missing',
    'ambiguous',
  ] as const)('keeps %s captured audit references unavailable without choosing a replacement', async (kind) => {
    const store = new InMemoryRunRecordStore();
    const external = {
      ...output,
      completion: {
        assessments: [],
        externalSourceAssessments: [
          { source: 'verification', recordId: 'proof', inputDigest: assessment.inputDigest },
        ],
      },
    };
    const { recordId } = await writeFixtureRecord(store, {
      customerId: 'customer',
      attempts: [{ id: 'review', activityType: 'fixture', extra: { outputData: external } }],
      parts:
        kind === 'missing'
          ? []
          : [
              proof('attempts/proof#1', output),
              proof('attempts/proof#2', { ...output, summary: 'Different captured output' }),
            ],
    });
    const record = await new RecordViewBuilder(store).build(recordId);
    const attempt = record?.attempts.find((entry) => entry.activityRecordId === 'review');
    if (attempt === undefined) throw new Error('review missing');
    expect(attemptEvidence(attempt).note).toContain('Verification proof is unavailable');
    expect(attemptEvidence(attempt).note).not.toContain('Completion eligible');
  });

  it('adds no own-attempt store read for a legacy run without completion facts', async () => {
    const get = vi.fn().mockRejectedValue(new Error('No extra read capability is available'));
    expect(await savedCompletionForRun('cr', 'own', undefined, { get })).toEqual({});
    expect(get).not.toHaveBeenCalled();
  });

  it('reuses the already-loaded own record for saved prompt facts without querying it again', async () => {
    const get = vi.fn().mockRejectedValue(new Error('No extra read capability is available'));
    const current = { id: 'own', changeRequestId: 'cr', outputData: output };
    const saved = await savedCompletionForRun('cr', 'own', undefined, { get }, current);
    expect(saved.savedCompletion).toEqual([
      { label: 'This attempt’s saved record', recordId: 'own', view },
    ]);
    expect(get).not.toHaveBeenCalled();
    expect(
      await savedCompletionForRun('cr', 'own', undefined, { get }, { ...current, id: 'other' }),
    ).toEqual({});
    expect(
      await savedCompletionForRun(
        'cr',
        'own',
        undefined,
        { get },
        { ...current, changeRequestId: 'foreign' },
      ),
    ).toEqual({});
    expect(get).not.toHaveBeenCalled();
  });

  it('does no source I/O for historical records without a completion part', async () => {
    const get = vi.fn();
    expect(
      (await savedCompletionForRecord({ changeRequestId: 'cr', outputData: {} }, { get })).state,
    ).toBe('absent');
    expect(get).not.toHaveBeenCalled();
  });
});

describe('Developer completion presentation', () => {
  it('keeps producer and own-receipt successful evidence out of the complete user input', async () => {
    const messages: string[] = [];
    for (const bytes of [100, 1_960_000]) {
      const stored = largeCompletionOutput(bytes);
      const before = JSON.stringify(stored);
      const saved = await savedCompletionForRun(
        'cr',
        'own',
        {
          levelDoers: new Set(['release_planner']),
          deliveries: new Map([
            ['release_planner', { recordId: 'planner-accepted', output: stored }],
          ]),
        },
        undefined,
        { id: 'own', changeRequestId: 'cr', outputData: stored },
      );
      const sections = userMessageSections(
        developerContext({
          ...saved,
          priorOutputs: { release_planner: stored },
        }),
      );
      const message = sections.map((section) => section.text).join('\n\n---\n\n');
      messages.push(message);
      expect(message).toContain('Completion eligible for finishing this attempt.');
      expect(message).toContain('id: "planner-accepted"');
      expect(message).toContain('id: "own"');
      expect(message).not.toContain('historical-proof:');
      expect(message).not.toContain('inputDigest');
      expect(JSON.stringify(stored)).toBe(before);
      // Detailed UI/audit output retains successful proof text.
      expect(renderSavedCompletion(savedCompletionOf(stored))).toContain('historical-proof:');
    }
    expect(messages[0]).toBe(messages[1]);
  });

  it('preserves exact current actions and unavailable facts, including oversized mandatory blockers', () => {
    const reason = 'mandatory-blocker:'.padEnd(1_100_000, 'b');
    const base = completionHandoffFor('own', {}).assessment;
    const blocked = {
      ...base,
      unresolved: base.unresolved.map((action) => ({
        ...action,
        evidence: action.evidence === null ? null : { ...action.evidence, reason },
      })),
    };
    const stored = {
      ...output,
      completion: {
        assessments: [blocked],
        current: blocked.inputDigest,
        externalSourceAssessments: [
          { source: 'plan', recordId: 'missing', inputDigest: 'unknown' },
        ],
      },
    };
    const text = userMessageSections(
      developerContext({
        savedCompletion: [{ label: 'Own', recordId: 'own', view: savedCompletionOf(stored) }],
      }),
    )
      .map((section) => section.text)
      .join('');
    expect(text).toContain(reason);
    expect(text).toContain('Completion blocked');
    expect(text).toContain('Plan proof is unavailable');
    expect(text).toContain('Recover the environment or finish diagnosis');
  });
});

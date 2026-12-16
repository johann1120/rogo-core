// resultFilesFor — an AgentResult → the files its step folder owes.
import { describe, expect, it } from 'vitest';
import type { AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import {
  getDeliverableSpec,
  MARKER_FAILED,
  parseMarker,
  parseVerdict,
  RESULT_JSON,
  RESULT_MD,
  resultFilesFor,
  verdictSpec,
} from '../../../src/change-requests/core/deliverables/index.js';

const NOW = new Date('2026-08-25T10:00:00.000Z');

function result(over: Partial<AgentResult>): AgentResult {
  return { status: 'success', outputData: null, artifacts: [], ...over };
}

describe('resultFilesFor', () => {
  it('delivers nothing for a human-task announce — the human will', () => {
    const files = resultFilesFor(
      getDeliverableSpec('cr_reviewer'),
      result({
        outputData: { shape: 'human_task', summary: 'waiting', ticketId: 't', waitingFor: 'x' },
      }),
      NOW,
    );
    expect(files).toBeNull();
  });

  it('writes a failed marker for a failed run, whatever the kind', () => {
    const files = resultFilesFor(
      getDeliverableSpec('developer'),
      result({ status: 'failed', errorMessage: 'boom' }),
      NOW,
    );
    expect(files).toHaveLength(1);
    expect(files?.[0]?.file).toBe(MARKER_FAILED);
    expect(parseMarker(files?.[0]?.content ?? '')).toMatchObject({
      status: 'failed',
      by: 'system',
      reason: 'boom',
      at: NOW.toISOString(),
    });
  });

  it('verdict kind: a review decision becomes VERDICT: approved|rejected + comments', () => {
    // No roster activity is a prose reviewer any more — the merge gate was the
    // last one (claude-5-prompt-alignment Phase 4.2). The mapping is still
    // live for a step delivered from an editor, so it is exercised against the
    // spec kind directly rather than through an activity that no longer has it.
    const files = resultFilesFor(
      verdictSpec(['approved', 'rejected', 'abandoned']),
      result({
        outputData: {
          shape: 'review_decision',
          summary: 'rejected',
          decision: 'rejected',
          comments: 'fix the null check',
          issues: [],
        },
      }),
      NOW,
    );
    expect(files?.[0]?.file).toBe(RESULT_MD);
    expect(parseVerdict(files?.[0]?.content ?? '')).toEqual({
      outcome: 'rejected',
      comments: 'fix the null check',
    });
  });

  it('structured kind: result.json is the payload, and nothing without one', () => {
    const files = resultFilesFor(
      getDeliverableSpec('design_triage'),
      result({
        outputData: {
          shape: 'structured',
          summary: 's',
          contractId: 'design_triage@1',
          payload: { verdict: { depth: 'minimal' } },
          documents: [],
        },
      }),
      NOW,
    );
    expect(files?.[0]?.file).toBe(RESULT_JSON);
    expect(JSON.parse(files?.[0]?.content ?? '')).toEqual({ verdict: { depth: 'minimal' } });

    expect(
      resultFilesFor(
        getDeliverableSpec('design_triage'),
        result({ outputData: { shape: 'raw', summary: 'x', rawOutput: 'x' } }),
        NOW,
      ),
    ).toBeNull();
  });

  it('report kind: a verifier decision maps to RESULT: passed|failed', () => {
    const failed = resultFilesFor(
      getDeliverableSpec('local_verification'),
      result({
        outputData: {
          shape: 'system_result',
          summary: 'verification failed',
          decision: 'rejected',
          comments: 'lint: 3 errors',
        },
      }),
      NOW,
    );
    expect(failed?.[0]?.content).toMatch(/^RESULT: failed\n\nlint: 3 errors\n$/);
    const passed = resultFilesFor(
      getDeliverableSpec('phase_committer'),
      result({ outputData: { shape: 'system_result', summary: 'committed abc' } }),
      NOW,
    );
    expect(passed?.[0]?.content).toMatch(/^RESULT: passed\n\ncommitted abc\n$/);
  });
});

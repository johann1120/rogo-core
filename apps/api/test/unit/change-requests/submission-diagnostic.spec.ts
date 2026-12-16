// The one submission diagnostic (model-step-tools 3.1): a waiver is read for the candidate in
// `dry_run` mode — never consumed — and the checks an accepted submit would run are named as not
// run. The parity of a dry run with the real submit is `review-panels-consolidator.spec.ts`'s
// "check_submission, beside the submit"; the operator's `cr_try_submit` is pinned in
// `agent-interface.int.spec.ts`.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import type { ISubmissionWaivers } from '../../../src/change-requests/core/ports/SubmissionWaivers.port.js';
import {
  completionCheckIdsOf,
  diagnoseSubmission,
} from '../../../src/change-requests/core/structured-contract/submission-diagnostic.js';

const schema = z.object({ note: z.string() });
const CONTRACT = {
  id: 'diagnose@1',
  submitTool: 'submit_x',
  schema,
  gate: (payload: { note: string }) => (payload.note === 'bad' ? 'The note is bad.' : null),
  gateFindings: (payload: { note: string }) =>
    payload.note === 'bad' ? [{ code: 'bad_note', reason: 'The note is bad.' }] : [],
  toOutput: () => ({}),
};

describe('diagnoseSubmission', () => {
  it('reads waivers in dry_run mode, so none is consumed', async () => {
    const modes: (string | undefined)[] = [];
    const waivers: ISubmissionWaivers = {
      forCandidate: (_contract, context, _payload, options) => {
        modes.push(options.mode);
        return Promise.resolve({
          context,
          recordRefusal: () => Promise.resolve(),
          accepted: () => Promise.resolve(),
        });
      },
    };
    const result = await diagnoseSubmission({
      contract: CONTRACT as never,
      gateContext: {},
      candidate: { note: 'fine' },
      submissionWaivers: waivers,
    });
    expect(result.kind).toBe('accepted');
    expect(modes).toEqual(['dry_run']);
  });

  it('returns the gate refusal with its findings, and the schema issues', async () => {
    const gate = await diagnoseSubmission({
      contract: CONTRACT as never,
      gateContext: {},
      candidate: { note: 'bad' },
    });
    expect(gate).toMatchObject({
      kind: 'gate',
      refusal: { reason: 'The note is bad.' },
      findings: [{ code: 'bad_note' }],
    });
    const shape = await diagnoseSubmission({
      contract: CONTRACT as never,
      gateContext: {},
      candidate: { note: 3 },
    });
    expect(shape.kind).toBe('schema');
  });

  it("names the developer's checks an accepted submit runs, as not run", () => {
    const ids = completionCheckIdsOf(developerContract);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.some((id) => /repo|check/u.test(id))).toBe(true);
  });
});

// The submission's run tools (model-step-tools Phase 3): `check_submission` — the run's own dry run
// (`diagnoseSubmission`, the function `cr_try_submit` calls). Presentation only: the name, the
// input shape, the description and the call.

import { z } from 'zod';

import { pagedResult } from '../../../agent-execution/core/ports/session-tool-pager.js';

import { crRunTool } from '../../core/run-tools/run-facts.js';

export const CHECK_SUBMISSION = 'check_submission';

export const checkSubmissionTool = crRunTool({
  name: CHECK_SUBMISSION,
  description:
    'Check a draft before you submit it: the same schema, repairs and gate rules as your submit ' +
    'tool, judged on this run as it stands, and nothing is saved — no review turn, no attempt ' +
    'spent. Send the payload you would submit as `candidate` (a revise envelope too, a ' +
    'consolidator its disposition). The answer is `accepted`, or every schema issue or gate ' +
    'finding at once, worded as the submit would refuse it, and `notRun` names the checks that ' +
    'run only after a submit is accepted.',
  inputShape: {
    candidate: z
      .record(z.string(), z.unknown())
      .describe('The payload exactly as you would send it to your submit tool.'),
  },
  needs: ['checkSubmission'],
  bind: (facts) => async (input) => {
    const candidate = z.record(z.string(), z.unknown()).safeParse(input['candidate']);
    if (!candidate.success)
      throw new Error(`${CHECK_SUBMISSION}: send the payload as \`candidate\`, an object.`);
    return await facts.checkSubmission(candidate.data);
  },
});

export const PREVIEW_DOCUMENT = 'preview_document';

export const previewDocumentTool = crRunTool({
  name: PREVIEW_DOCUMENT,
  description:
    'See the documents your submit would write for a draft, before you submit it: the bytes your ' +
    'renderer writes, each line numbered as a citation counts it, every section a ' +
    '`<file>#<section>` citation can name, and `repeated` — a name two sections share, which a ' +
    'citation cannot name. Send the payload you would submit as `candidate`; nothing is saved. ' +
    'A long answer is paged: call again with the same candidate and `page` set to `next`.',
  inputShape: {
    candidate: z
      .record(z.string(), z.unknown())
      .describe('The payload exactly as you would send it to your submit tool.'),
    page: z
      .string()
      .max(20)
      .optional()
      .describe('Only to read on: the `next` an earlier answer returned.'),
  },
  needs: ['previewDocument', 'responseLimit'],
  bind: (facts) => async (input) => {
    const candidate = z.record(z.string(), z.unknown()).safeParse(input['candidate']);
    if (!candidate.success)
      throw new Error(`${PREVIEW_DOCUMENT}: send the payload as \`candidate\`, an object.`);
    const page = typeof input['page'] === 'string' ? input['page'] : undefined;
    return pagedResult(await facts.previewDocument(candidate.data), facts.responseLimit, page);
  },
});

export const CHECK_CLAIMS = 'check_claims';

export const checkClaimsTool = crRunTool({
  name: CHECK_CLAIMS,
  description:
    'Check the claims your draft states before you submit it, the way the gate and the claim ' +
    'verifier read them on this worktree: each comes back `holds`, `refuted` (a quote not at its ' +
    'line, a symbol only mentioned where you said it is declared), `undeterminable` with why, or ' +
    '`unreadable`. Send them as `claims`, in your submit schema’s claim shape. Nothing is saved.',
  inputShape: {
    claims: z.array(z.record(z.string(), z.unknown())).max(200).describe('The draft claims.'),
  },
  needs: ['checkClaims'],
  bind: (facts) => async (input) => await facts.checkClaims(input['claims']),
});

export const ANSWER_READY_CHECK = 'answer_ready_check';

export const answerReadyCheckTool = crRunTool({
  name: ANSWER_READY_CHECK,
  description:
    'Answer the "ready for review?" turn without sending your whole payload again, when nothing ' +
    'needs fixing: `acceptedDigest` as the turn shows it, and `readyCheck` — one entry per item ' +
    'it asked. It is refused once your accepted submit or the work changed since; then call your ' +
    'submit tool with the whole payload and `readyCheck`. The gate judges it as a submit.',
  inputShape: {
    acceptedDigest: z.string().min(1).max(64).describe('The digest the turn names.'),
    readyCheck: z
      .array(z.record(z.string(), z.unknown()))
      .min(1)
      .describe('One `{ ref, outcome, proof }` per item the turn asked.'),
  },
  needs: ['answerReadiness'],
  bind: (facts) => async (input, ctx) => {
    const digest = input['acceptedDigest'];
    if (typeof digest !== 'string' || digest === '')
      throw new Error(`${ANSWER_READY_CHECK}: send the turn's \`acceptedDigest\`.`);
    return await facts.answerReadiness(
      { acceptedDigest: digest, readyCheck: input['readyCheck'] },
      ctx,
    );
  },
});

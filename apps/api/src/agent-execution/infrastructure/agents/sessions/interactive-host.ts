// The interactive host (Phase 12) — the one host with an owner dialogue,
// because a live session has a person on the other end. It runs only in the
// api process: constructed in `wireApiPorts()` and handed to the session
// service, never resolved from a registry.
//
// Its submission is whatever the live session's draft holds: the model
// submits through the contract's hosted tool during the session, and the
// engine reads that draft when the step is finalized from the committed
// `result.json` (the finalize host). So `obtainSubmission` never waits — a
// session that has not submitted yet has simply not delivered.

import { recordedGateDefect } from '../../../../change-requests/core/structured-contract/gate-defect.js';
import type {
  ActivityHost,
  Submission,
} from '../../../../change-requests/core/structured-contract/index.js';

export function createInteractiveHost(): ActivityHost {
  return {
    obtainSubmission: ({ session, spec }): Promise<Submission> => {
      const defect = recordedGateDefect(session.state, spec.contract.submitTool);
      if (defect !== null) {
        return Promise.resolve({
          payload: undefined,
          degraded: false,
          reason: 'gate_defect',
          diagnostics: `${defect.code} repeatedly refused carried ${defect.field} item ${defect.id}`,
        });
      }
      const payload = session.state.submitted();
      return Promise.resolve(
        payload === undefined
          ? {
              payload: undefined,
              degraded: false,
              reason: 'no_submit',
              diagnostics: 'the live session has not submitted',
            }
          : { payload, degraded: false },
      );
    },
    // Relayed through the tool's own invocation context: the live session's
    // question channel is the one the owner is watching.
    ownerDialogue: (ctx, callId, questionIds) => ctx.awaitOwnerAnswer(callId, questionIds),
    // A run enabled to ask the person asks in the session, through the same dialogue
    // (_plans/mvp-rework/05-asking-the-person.md, "Hosted runs").
    personAsk: 'in_session',
  };
}

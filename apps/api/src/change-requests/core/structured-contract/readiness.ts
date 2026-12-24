// A readiness answer in place of a whole resubmit (model-step-tools 3.4). After a run's first
// accepted submit, the ready-for-review turn asks it item by item whether it is ready
// (`completion/ready-for-review.ts`), and its answer was a whole resubmission carrying `readyCheck`
// — the payload sent again only to attach the answers. Here the answer can come alone: bound to
// the accepted payload by its digest and to the work by its tree, both taken when the submit was
// accepted, and refused once either changed — then the whole payload is sent, as before. An answer
// taken is the accepted payload with its `readyCheck` put through the submit itself, so the gate
// judges it as it judges every submission.

import {
  type SessionToolContext,
  ToolCallRefusedError,
} from '../../../agent-execution/core/ports/session-tools.js';
import { payloadDigest } from '../../../shared/core/domain/content-digest.js';
import type { ComposedContractSession } from './build-config.js';

export interface ReadinessBinding {
  // `payloadDigest` of the accepted payload.
  readonly digest: string;
  // The work's tree when it was accepted; null when it could not be read.
  readonly tree: string | null;
}

export interface ReadinessAnswer {
  acceptedDigest: string;
  readyCheck: unknown;
}

/**
 * The session with its submit tool recording the binding of every accepted submit, and the
 * readiness answer bound to it. `readTree`: the work's tree now; absent, the work is the payload
 * alone (a contract whose deliverable is its documents).
 */
export function withReadinessBinding<TPayload, TToolsInput>(
  session: ComposedContractSession<TPayload, TToolsInput>,
  submitTool: string,
  readTree?: () => Promise<string | null>,
  onAccepted?: (binding: ReadinessBinding) => Promise<void>,
): {
  session: ComposedContractSession<TPayload, TToolsInput>;
  answer: (input: ReadinessAnswer, ctx: SessionToolContext) => Promise<unknown>;
} {
  let binding: ReadinessBinding | null = null;
  const submit = session.sessionTools.tools.find((tool) => tool.name === submitTool);
  if (submit === undefined) throw new Error(`no ${submitTool} to bind a readiness answer to`);
  const recording = {
    ...submit,
    handler: async (...args: Parameters<typeof submit.handler>) => {
      const before = session.state.submitted();
      const result = await submit.handler(...args);
      const accepted = session.state.submitted();
      binding =
        accepted === undefined
          ? null
          : {
              digest: payloadDigest(accepted),
              tree: readTree === undefined ? null : await readTree(),
            };
      if (binding !== null && accepted !== before) await onAccepted?.(binding);
      return result;
    },
  };
  const answer = async (input: ReadinessAnswer, ctx: SessionToolContext): Promise<unknown> => {
    const accepted = session.state.submitted();
    if (binding === null || accepted === undefined)
      throw new ToolCallRefusedError(
        `No ${submitTool} was accepted in this run yet: there is nothing a readiness answer can answer.`,
      );
    if (input.acceptedDigest !== binding.digest)
      throw new ToolCallRefusedError(
        `acceptedDigest ${input.acceptedDigest} is not the accepted ${submitTool} (${binding.digest}): call ${submitTool} with the whole payload and your readyCheck.`,
      );
    if (readTree !== undefined) {
      const now = await readTree();
      if (binding.tree === null || now === null || now !== binding.tree)
        throw new ToolCallRefusedError(
          `The work changed since your ${submitTool} was accepted: call ${submitTool} with the whole payload, fixed, and your readyCheck.`,
        );
    }
    const whole = { ...(accepted as Record<string, unknown>), readyCheck: input.readyCheck };
    return await recording.handler(whole, ctx);
  };
  return {
    session: {
      ...session,
      sessionTools: {
        ...session.sessionTools,
        tools: session.sessionTools.tools.map((tool) =>
          tool.name === submitTool ? recording : tool,
        ),
      },
    },
    answer,
  };
}

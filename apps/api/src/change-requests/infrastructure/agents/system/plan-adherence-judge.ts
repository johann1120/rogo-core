// G6 — the SAMPLED LLM half of the cross-phase consistency oracle: "does the
// committed implementation satisfy the phase plan?" Opt-in via
// `planning.consistencyOracleLlm` (env CONSISTENCY_ORACLE_LLM), read per call through
// the settings registry with its model, so a global override applies at once (6.2). On, it runs
// Claude Code on the operator's
// subscription (llm-provider-design D13) — no Anthropic API key. Off → returns
// null and the completion port is never touched, keeping the credential-free
// gate hermetic. The model is reached through ITextCompletion, never the SDK
// directly.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';

import { getLogger } from '../../../../logger.js';
import { getTextCompletion } from '../../../../models/core/ports/TextCompletion.port.js';
import {
  CONSISTENCY_ORACLE_LLM,
  CONSISTENCY_ORACLE_MODEL,
} from '../../../../platform/core/domain/settings/planning.js';
import { getSettings } from '../../../../platform/core/ports/Settings.port.js';
import { readJsonReply } from '../../../../shared/core/domain/model-reply.js';

export interface PlanAdherenceJudgment {
  satisfiesPlan: boolean;
  reason: string;
}

// What the sampled judge came to (run-logging 2.9): off, a judgment, or a judge that failed — its
// call threw or its reply could not be read. A failed judge is said, never read as "not asked".
export type PlanAdherenceOutcome =
  | { status: 'off' }
  | ({ status: 'judged' } & PlanAdherenceJudgment)
  | { status: 'failed'; detail: string };

const judgmentSchema = z.object({
  satisfiesPlan: z.boolean(),
  reason: z.string().optional(),
});

const PROMPT = `You are a strict reviewer checking whether a committed code diff implements a phase plan.
Reply with ONLY a JSON object: {"satisfiesPlan": boolean, "reason": "<one sentence>"}.
Set satisfiesPlan=false if the diff omits planned work, contradicts the plan, or is empty when the plan demanded changes.

PHASE PLAN:
`;

// `off` when the LLM check is disabled. Best-effort when enabled: a model hiccup or a reply that
// cannot be read logs loudly and comes back `failed` (the deterministic checks still ran) — it
// never fails the phase commit.
export async function judgePlanAdherence(
  planText: string,
  diff: string,
): Promise<PlanAdherenceOutcome> {
  const settings = getSettings();
  if (!(await settings.get(CONSISTENCY_ORACLE_LLM))) return { status: 'off' };
  const model = await settings.get(CONSISTENCY_ORACLE_MODEL);
  // Never null: the declaration has a default, so an override of null is refused.
  if (model === null) return { status: 'off' };
  const startedAt = Date.now();
  let text: string;
  try {
    // Read-only: the port's adapter disallows every action tool, and the plan
    // and diff are handed over as text. Claude runs on the subscription unless `apiKeyFor` lists
    // the judges (claude-api-key-per-use, 3.4).
    text = await getTextCompletion().complete(`${PROMPT}${planText}\n\nDIFF:\n${diff}`, {
      model,
      authMode: 'subscription',
      apiKeyUse: 'judges',
    });
  } catch (error) {
    getLogger().warn({ model, err: error }, 'consistency_oracle.llm.failed');
    return {
      status: 'failed',
      detail: `the judge's call failed: ${errorMessage(error)}`,
    };
  }
  const read = readJsonReply(text, judgmentSchema, { mode: 'first_object' });
  if (!read.ok) {
    getLogger().warn(
      {
        model,
        kind: read.kind,
        detail: read.detail,
        ...(read.excerpt !== undefined && { evidence: read.excerpt }),
        durationMs: Date.now() - startedAt,
      },
      'consistency_oracle.reply_unparsed',
    );
    return {
      status: 'failed',
      detail: `the judge's reply could not be read (${read.kind}): ${read.detail}`,
    };
  }
  const judgment = { satisfiesPlan: read.value.satisfiesPlan, reason: read.value.reason ?? '' };
  getLogger().info(
    { model, satisfiesPlan: judgment.satisfiesPlan, durationMs: Date.now() - startedAt },
    'consistency_oracle.judged',
  );
  return { status: 'judged', ...judgment };
}

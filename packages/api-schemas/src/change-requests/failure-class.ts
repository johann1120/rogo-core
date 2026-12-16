import { z } from 'zod';

// Why a step's attempt failed, typed (_plans/change-request-agent-interface.md, 3.2): written on
// the failed activity record (`activity_records.failure_class`) by the executor, where the
// failure is known, and read by the agent interface's policy (3.1) — `retry_step` acts alone
// only on `infrastructure`. The classification itself is the api's
// (`change-requests/core/domain/failure-class.ts`); this is its stored and wire shape.

// What kind of failure it was — the one thing the policy branches on.
// - `infrastructure`: proven transient and outside the change — a provider that failed over
//   (rate limited, unreachable, server error, timeout) or was not answering before the step
//   started, or a git push that dropped its connection. The same step again can succeed.
// - `model`: the agent ran and stopped without delivering — a turn or budget ceiling, no submit
//   at all, or no progress (its accepted payload kept drawing the same finding, and was discarded).
// - `validation`: what the agent delivered was refused — every submit rejected on its payload,
//   or a result the executor cannot record.
// - `delivery`: the agent's result is on the record but delivering it (artifacts, the step
//   commit, the push) failed for a reason that is not a dropped connection.
// - `unknown`: anything not proven to be one of the above. Never retried alone.
export const failureKindSchema = z.enum([
  'infrastructure',
  'model',
  'validation',
  'delivery',
  'unknown',
]);
export type FailureKind = z.infer<typeof failureKindSchema>;

// Where the classification was read from, named before any policy reads it (3.2).
// - `provider_error`: a `HeadlessRunError` in the thrown error's cause chain; `detail` is its
//   `ErrorClass`.
// - `provider_unavailable`: a `ProviderUnavailableError` — the step's provider did not answer
//   before the step started; `detail` is its `ErrorClass`.
// - `git_transient`: a push that failed on a dropped connection (`isTransientPushError`) after
//   its own retries; `detail` is `push`.
// - `ceiling`: the agent returned `failed` on a ceiling (`output_data.reason` max_turns|budget);
//   `detail` is the ceiling.
// - `no_submit`: the agent returned `failed` without calling its submit tool; `detail` is
//   `no_submit`.
// - `submit_rejected`: the run stopped because its submits kept being refused
//   (`output_data.reason` rejected_submits); `detail` is `rejected_submits`.
// - `no_progress`: the headless host stopped the run because its accepted payload drew the same
//   finding three turns in a row (`output_data.reason` no_progress); the payload was not
//   delivered; `detail` is `no_progress`.
// - `result_shape`: the agent's result failed the executor's shape check (`assertResultShape`).
// - `agent_result`: the agent returned `failed` or `blocked` and said nothing more; `detail` is
//   the status.
// - `post_run_delivery`: delivery after the record closed failed (`post-run: <reason>`);
//   `detail` is `delivery`.
// - `cancelled`: the operator's cancel; `detail` is `cancelled`.
// - `thrown`: any other error thrown inside the attempt; `detail` is the error's name.
export const failureSourceSchema = z.enum([
  'provider_error',
  'provider_unavailable',
  'git_transient',
  'ceiling',
  'no_submit',
  'submit_rejected',
  'gate_defect',
  'no_progress',
  'result_shape',
  'agent_result',
  'post_run_delivery',
  'cancelled',
  'thrown',
]);
export type FailureSource = z.infer<typeof failureSourceSchema>;

export const failureClassSchema = z.object({
  kind: failureKindSchema,
  source: failureSourceSchema,
  detail: z.string(),
});
export type FailureClass = z.infer<typeof failureClassSchema>;

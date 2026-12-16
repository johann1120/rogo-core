import {
  redactCapturedTurns,
  scrubSecretsInString,
  scrubSecretsInValue,
} from '../../../../core/domain/agent-trace-redaction.js';
import type { RunResult } from '../../../../core/ports/HeadlessAgentRunner.port.js';

// Inputs are drive-local and already priced on their own route. Failed subscription attempts
// are filed by SubscriptionGate and never appear among these completed drive results.
export function aggregateContinuationRuns(runs: readonly RunResult[]): RunResult | null {
  const last = runs.at(-1);
  if (last === undefined) return null;
  let turnOffset = 0;
  let requestOffset = 0;
  const turns: RunResult['turns'] = [];
  const transcript: RunResult['transcript'] = [];
  const requests: NonNullable<RunResult['requests']> = [];
  const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  for (const run of runs) {
    turns.push(...run.turns.map((turn) => ({ ...turn, index: turn.index + turnOffset })));
    transcript.push(
      ...run.transcript.map((entry) => ({ ...entry, turn: entry.turn + turnOffset })),
    );
    requests.push(
      ...(run.requests ?? []).map((request) => ({
        ...request,
        index: request.index + requestOffset,
        prompt: request.prompt + turnOffset,
      })),
    );
    turnOffset += Math.max(
      run.numTurns,
      ...run.turns.map((turn) => turn.index),
      ...run.transcript.map((entry) => entry.turn),
      ...(run.requests ?? []).map((request) => request.prompt),
    );
    requestOffset += Math.max(0, ...(run.requests ?? []).map((request) => request.index));
    usage.inputTokens += run.usage.inputTokens;
    usage.outputTokens += run.usage.outputTokens;
    usage.totalTokens += run.usage.totalTokens;
  }
  // The cached share is known only when every drive reported it (CR-17): a sum over a drive that
  // did not would read as a measured count, so then it stays absent (unknown).
  const cached = runs.every((run) => run.usage.cachedInputTokens !== undefined)
    ? runs.reduce((sum, run) => sum + (run.usage.cachedInputTokens ?? 0), 0)
    : undefined;
  return {
    ...last,
    usage: cached === undefined ? usage : { ...usage, cachedInputTokens: cached },
    turns,
    transcript,
    ...(runs.some((run) => run.requests !== undefined) ? { requests } : {}),
    totalCostUsd: runs.every((run) => run.totalCostUsd !== null)
      ? runs.reduce((sum, run) => sum + (run.totalCostUsd ?? 0), 0)
      : null,
    numTurns: runs.reduce((sum, run) => sum + run.numTurns, 0),
    durationMs: runs.reduce((sum, run) => sum + run.durationMs, 0),
    followUps: runs.reduce((sum, run) => sum + (run.followUps ?? 0), 0),
    upstreamRetries: runs.reduce((sum, run) => sum + (run.upstreamRetries ?? 0), 0),
    followUpChecks: runs.flatMap((run) => run.followUpChecks ?? []),
    transcriptFiles: [...new Set(runs.flatMap((run) => run.transcriptFiles ?? []))],
    // sessionCostUsd belongs solely to the last provider session and is deliberately unsummed.
    segmentAccounting: true,
  };
}

// Durable recovery reports obey the same capture policy as normal traces. Payload and draft
// remain complete contract evidence; reporting does not create a second unrestricted trace.
export function continuationReportRun(run: RunResult, captureContent: boolean): RunResult {
  const report = {
    ...run,
    finalText: captureContent ? scrubSecretsInString(run.finalText) : '',
    turns: redactCapturedTurns(run.turns, captureContent),
    transcript: run.transcript.map(({ text, ...entry }) =>
      captureContent && text !== undefined ? { ...entry, text: scrubSecretsInString(text) } : entry,
    ),
  };
  return scrubSecretsInValue(report) as RunResult;
}

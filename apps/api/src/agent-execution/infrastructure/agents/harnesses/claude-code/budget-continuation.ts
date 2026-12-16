import { canonicalJson } from '../../../../../change-requests/core/state/projection.js';
import {
  type BudgetContinuationState,
  BudgetContinuationStateError,
  type BudgetNudgeId,
  isBudgetNudge,
  sameBudgetOwner,
} from '../../../../../change-requests/core/structured-contract/budget-continuation-state.js';
import { serializeBudgetDraft } from '../../../../../change-requests/core/structured-contract/budget-draft-mutation.js';
import type { DraftStateView } from '../../../../../change-requests/core/structured-contract/contract.js';
import type { RunContinuation } from '../../../../core/domain/agent.js';
import type {
  BudgetContinuationContext,
  BudgetContinuationStop,
} from '../../../../core/ports/BudgetContinuations.port.js';
import type { RunResult } from '../../../../core/ports/HeadlessAgentRunner.port.js';
import { continuationReportRun } from './continuation-accounting.js';

export interface BudgetHostOptions {
  context: BudgetContinuationContext;
  deadlineAt: number;
  agentSessionId: string;
  captureBaseline?: (
    draft: Record<string, unknown>,
    segment: number,
  ) => Promise<{ restoreWorkspace(): Promise<void> }>;
  priceSegment(run: RunResult): Promise<RunResult>;
  repairSegment?: (
    agentSessionId: string,
    reports: readonly Record<string, unknown>[],
  ) => Promise<void>;
}

export function budgetController(
  options: BudgetHostOptions,
  state: DraftStateView,
  contractId: string,
  persist: (patch: Record<string, unknown>) => Promise<void>,
  marginMs: number,
  captureContent = false,
) {
  let baseline: { restoreWorkspace(): Promise<void> } | undefined;
  let progressPayload: unknown;
  const metadata = () => {
    const current = state.budgetContinuation?.();
    if (current === undefined || !sameBudgetOwner(current.owner, options.context.owner))
      throw new BudgetContinuationStateError(
        'Continuation host has no matching canonical execution owner',
      );
    return current;
  };
  const save = async () => {
    await persist(state.draftPatch());
  };
  const repair = async (extra?: {
    agentSessionId: string | null;
    report: Record<string, unknown>;
  }): Promise<void> => {
    const grouped = new Map<string, Record<string, unknown>[]>();
    const include = (id: string | null, report: Record<string, unknown>): void => {
      if (id === null || id === options.agentSessionId) return;
      const reports = grouped.get(id) ?? [];
      reports.push(report);
      grouped.set(id, reports);
    };
    for (const entry of metadata().completedSegments) {
      const stored = await options.context.delegate.load(entry.reportRef, metadata().owner);
      include(stored.agentSessionId, stored.report);
      progressPayload = stored.payload;
    }
    if (extra !== undefined) include(extra.agentSessionId, extra.report);
    for (const [id, reports] of grouped) {
      if (options.repairSegment === undefined)
        throw new BudgetContinuationStateError(
          'Continuation old-session accounting repair is unavailable',
        );
      await options.repairSegment(id, reports);
    }
  };
  const ensureSource = async (
    candidate: BudgetContinuationState,
    run: RunResult | null,
  ): Promise<BudgetContinuationState> => {
    let current = candidate;
    const header = {
      sourceId: `${current.owner.activityRecordId}:submission:${String(current.acceptedRevision)}`,
      owner: current.owner,
      contractId,
      draftRevision: current.acceptedRevision,
      segment: current.segment,
      originalDeadlineAt: current.originalDeadlineAt,
    };
    if (current.source === null) {
      const existing = await options.context.delegate.findPartial(header);
      const payload = state.submitted();
      if (existing !== null && canonicalJson(existing.stored.payload) !== canonicalJson(payload))
        throw new BudgetContinuationStateError(
          'Continuation accepted payload conflicts with immutable evidence',
        );
      const ref =
        existing?.ref ??
        (await options.context.delegate.persistPartial(header, {
          payload,
          draft: state.draftPatch(),
          report: {
            run: run === null ? null : continuationReportRun(run, captureContent),
            complete: run !== null,
          },
          agentSessionId: options.agentSessionId,
        }));
      current = { ...metadata(), source: { ...header, partialRef: ref } };
      state.updateBudgetContinuation?.(current);
      await save();
    }
    const source = current.source;
    if (source === null)
      throw new BudgetContinuationStateError('Continuation source was not persisted');
    return { ...current, source };
  };
  return {
    deadlineAt: () => Math.min(metadata().originalDeadlineAt, options.deadlineAt),
    async initialize(): Promise<void> {
      metadata();
      await save();
      if (metadata().phase === 'driving' || metadata().phase === 'final') await repair();
    },
    pending: () => metadata().phase === 'accepted_partial' || metadata().phase === 'reserved',
    accepted: () => state.acceptedSubmissionPersisted?.() === true,
    async nudge(checkId: string): Promise<number | null> {
      if (!isBudgetNudge(checkId)) return null;
      return await serializeBudgetDraft(state, async () => {
        const current = metadata();
        if (current.phase !== 'driving' || state.submitted() !== undefined) return null;
        if (
          !current.nudges.some(
            (nudge) =>
              nudge.segment === current.segment &&
              nudge.checkId === checkId &&
              nudge.status !== 'dropped',
          )
        ) {
          state.updateBudgetContinuation?.({
            ...current,
            nudges: [...current.nudges, { segment: current.segment, checkId, status: 'offered' }],
          });
          await save();
        }
        return current.segment;
      });
    },
    async disposition(
      segment: number,
      checkId: BudgetNudgeId,
      disposition: 'sent' | 'dropped',
    ): Promise<void> {
      await serializeBudgetDraft(state, async () => {
        const current = metadata();
        const nudges = current.nudges.map((nudge) =>
          nudge.segment === segment && nudge.checkId === checkId && nudge.status === 'offered'
            ? { ...nudge, status: disposition }
            : nudge,
        );
        state.updateBudgetContinuation?.({ ...current, nudges });
        await save();
      });
    },
    async baseline(): Promise<{ restoreWorkspace(): Promise<void> } | undefined> {
      baseline ??= await options.captureBaseline?.(state.draftPatch(), metadata().segment);
      return baseline;
    },
    async continue(
      run: RunResult | null,
      signal?: AbortSignal,
    ): Promise<BudgetContinuationStop | null> {
      return await serializeBudgetDraft(state, async () => {
        signal?.throwIfAborted();
        let current = metadata();
        if (current.phase === 'stopped') return stopOf(current);
        if (!pendingPhase(current.phase)) return null;
        current = await ensureSource(current, run);
        const source = sourceOf(current);
        if (unconfirmedNudge(current)) {
          current = {
            ...metadata(),
            phase: 'stopped',
            receipt: { accepted: false, sourceId: source.sourceId, reason: 'unavailable' },
          };
          state.updateBudgetContinuation?.(current);
          await save();
          return stopOf(current);
        }
        if (current.receipt === null) {
          const receipt = await options.context.delegate.reserve(source, {
            ...(signal === undefined ? {} : { signal }),
            deadlineAt: this.deadlineAt(),
          });
          current = { ...metadata(), receipt, phase: receipt.accepted ? 'reserved' : 'stopped' };
          state.updateBudgetContinuation?.(current);
          await save();
        }
        const receipt = current.receipt;
        if (receipt?.accepted !== true) return stopOf(current);
        signal?.throwIfAborted();
        if (this.deadlineAt() - Date.now() <= Math.max(0, marginMs)) {
          state.updateBudgetContinuation?.({
            ...metadata(),
            phase: 'stopped',
            receipt: { accepted: false, sourceId: source.sourceId, reason: 'deadline' },
          });
          await save();
          return { kind: 'deadline', sourceId: source.sourceId, partialRef: source.partialRef };
        }
        const stored = await options.context.delegate.load(source.partialRef, current.owner);
        await repair({ agentSessionId: stored.agentSessionId, report: stored.report });
        progressPayload = stored.payload;
        state.updateBudgetContinuation?.({
          ...metadata(),
          completedSegments: [
            ...metadata().completedSegments.filter((entry) => entry.segment !== current.segment),
            {
              segment: current.segment,
              reportRef: source.partialRef,
              agentSessionId: stored.agentSessionId,
            },
          ],
        });
        state.beginBudgetSegment?.();
        // Capture files and the exact driving draft as one durable baseline before another prompt.
        baseline = await options.captureBaseline?.(state.draftPatch(), metadata().segment);
        await save();
        return null;
      });
    },
    brief(): RunContinuation | undefined {
      const current = metadata();
      if (current.segment === 1) return undefined;
      const message = `Continue approved segment ${String(current.segment)}. Preserve all earlier net file changes and report_step facts. Complete the remaining declared plan steps. Your final submission must independently include every declared step and the complete result; previous partial payloads are not merged into it. Continue against the same original revise base, failed list and allowed files.`;
      const latest = new Map<string, Record<string, unknown>>();
      for (const call of state.toolCalls()) {
        if (call.tool === 'report_step' && typeof call.input['step'] === 'string')
          latest.set(call.input['step'], call.input);
      }
      const facts = `

Latest reported plan steps: ${JSON.stringify([...latest.values()])}
Previous accepted partial (progress only): ${JSON.stringify(progressPayload ?? null)}`;
      return { message: message + facts, freshSection: message + facts };
    },
  };
}

function stopOf(state: BudgetContinuationState): BudgetContinuationStop {
  if (state.source === null)
    throw new BudgetContinuationStateError('Stopped continuation has no immutable source');
  const reason = state.receipt?.accepted === false ? state.receipt.reason : 'ownership';
  return {
    kind: reason === 'limit' || reason === 'deadline' ? reason : 'ownership',
    sourceId: state.source.sourceId,
    partialRef: state.source.partialRef,
  };
}

function unconfirmedNudge(state: BudgetContinuationState): boolean {
  return (
    state.receipt === null &&
    !state.nudges.some((nudge) => nudge.segment === state.segment && nudge.status === 'sent')
  );
}

function pendingPhase(phase: BudgetContinuationState['phase']): boolean {
  return phase === 'accepted_partial' || phase === 'reserved';
}

function sourceOf(state: BudgetContinuationState) {
  if (state.source === null)
    throw new BudgetContinuationStateError('Continuation source was not persisted');
  return state.source;
}

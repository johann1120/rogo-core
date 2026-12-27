// PrismaSessionTracker writes one AgentSession row per logical agent run.
// `tokensInput/Output` are Int with default 0 — null usage coalesces to zero
// here so the schema stays free of nullable counters (P4-D11).
//
// `apiCostUsd` is the ONE exception and is deliberately nullable: `0` means
// the run was free (a local, unauthenticated endpoint) and `NULL` means it was
// billed and the provider did not say how much. Coalescing the second into the
// first writes a false zero into the record, which is the whole defect
// `_plans/audit-step-tokens-cost-and-time.md` exists to fix.

import { Prisma, type PrismaClient } from '@prisma/client';
import type {
  EndSessionParams,
  StartSessionParams,
} from '../../../../change-requests/core/domain/inputs.js';
import { env } from '../../../../env.js';
import { scrubSecretsInString } from '../../../core/domain/agent-trace-redaction.js';
import type {
  ContinuationSessionSpend,
  InterruptedSpend,
  ISessionTracker,
} from '../../../core/ports/SessionTracker.port.js';

function purposeOf(result: EndSessionParams): { purpose?: string; effort?: string } {
  return {
    ...(result.purpose !== undefined && { purpose: result.purpose }),
    ...(result.effort != null && { effort: result.effort }),
  };
}

export class PrismaSessionTracker implements ISessionTracker {
  constructor(private readonly prisma: PrismaClient) {}

  async startSession(params: StartSessionParams): Promise<{ id: string }> {
    const row = await this.prisma.agentSession.create({
      data: {
        ...(params.owner === undefined
          ? { activityRecordId: params.activityRecordId }
          : {
              ownerFeature: params.owner.feature,
              ownerId: params.owner.id,
              customerId: params.owner.customerId,
            }),
        agentId: params.agentId,
        // How the link reaches its model (CR-17), on the row it opens so an interrupted run
        // keeps its route. Absent: NULL.
        authMode: params.authMode ?? null,
        // The subscription its link counts against, when the opener knows it (6.1). Absent: NULL,
        // for the gate to stamp.
        subscriptionId: params.subscriptionId ?? null,
        status: 'active',
        // The Rogo build the session ran under (run-analysis-service 2.1).
        deploySha: env.DEPLOY_SHA,
        ...(params.purpose !== undefined && { metadata: { purpose: params.purpose } }),
        startedAt: params.startedAt ?? new Date(),
      },
      select: { id: true },
    });
    return { id: row.id };
  }

  async stampSubscription(id: string, subscriptionId: string | null): Promise<boolean> {
    const stamped = await this.prisma.agentSession.updateMany({
      where: { id, status: 'active' },
      data: { subscriptionId },
    });
    return stamped.count === 1;
  }

  async endSession(id: string, result: EndSessionParams): Promise<void> {
    // G2 — the prompt/config/template hashes are fingerprints (never the
    // content) so they persist unconditionally. The resolved prompt TEXT is
    // agent content (G7), persisted only under CAPTURE_AGENT_CONTENT, scrubbed.
    const metadata: Record<string, unknown> = {
      transcript: result.transcript ?? [],
      ...(result.promptHash !== undefined && { promptHash: result.promptHash }),
      ...(result.configHash !== undefined && { configHash: result.configHash }),
      ...(result.templateSha !== undefined && { templateSha: result.templateSha }),
      ...(env.CAPTURE_AGENT_CONTENT && result.resolvedPromptText !== undefined
        ? { resolvedPromptText: scrubSecretsInString(result.resolvedPromptText) }
        : {}),
      // Sizes, not content — recorded whatever CAPTURE_AGENT_CONTENT says.
      ...(result.promptBytes !== undefined && { promptBytes: result.promptBytes }),
      ...(result.followUps !== undefined && { followUps: result.followUps }),
      ...(result.followUpChecks !== undefined && { followUpChecks: result.followUpChecks }),
      ...(result.upstreamRetries !== undefined && { upstreamRetries: result.upstreamRetries }),
      ...(result.subscription !== undefined && { subscription: result.subscription }),
      ...purposeOf(result),
    };
    await this.prisma.agentSession.update({
      where: { id },
      data: {
        status: result.status,
        tokensInput: result.tokenUsage?.inputTokens ?? 0,
        tokensOutput: result.tokenUsage?.outputTokens ?? 0,
        // Unlike the counters above, never coalesced: NULL is "not reported" (CR-17).
        tokensCachedInput: result.tokenUsage?.cachedInputTokens ?? null,
        apiCostUsd: result.estimatedCost === null ? null : new Prisma.Decimal(result.estimatedCost),
        model: result.model,
        ...(result.answeredModel !== undefined && { answeredModel: result.answeredModel }),
        // The row opened with neither, so absent and null both file NULL.
        provider: result.provider ?? null,
        modelEntryId: result.modelEntryId ?? null,
        presetVersion: result.presetVersion ?? null,
        harness: result.harness ?? null,
        ...(result.promptHash !== undefined && { promptHash: result.promptHash }),
        ...(result.configHash !== undefined && { configHash: result.configHash }),
        ...(result.templateSha !== undefined && { templateSha: result.templateSha }),
        errorMessage: result.errorMessage,
        ...harnessSessionOf(result),
        ...runEndOf(result),
        // Turn-by-turn transcript + fingerprints live in metadata — the CR
        // snapshot reads the transcript back for the Transcript tab.
        metadata: metadata as unknown as Prisma.InputJsonValue,
        endedAt: new Date(),
      },
    });
  }

  async repairContinuationSession(
    agentSessionId: string,
    activityRecordId: string,
    spend: ContinuationSessionSpend,
  ): Promise<boolean> {
    const repaired = await this.prisma.agentSession.updateMany({
      where: { id: agentSessionId, activityRecordId, status: 'active' },
      data: {
        status: 'failed',
        tokensInput: spend.usage?.inputTokens ?? 0,
        tokensOutput: spend.usage?.outputTokens ?? 0,
        tokensCachedInput: spend.usage?.cachedInputTokens ?? null,
        apiCostUsd: null,
        errorMessage:
          'Interrupted between durable continuation segments; unrecorded interval is unknown',
        metadata: {
          continuationRecovery: {
            complete: false,
            knownCostUsd: spend.knownCostUsd,
            segments: spend.segments,
          },
        } as unknown as Prisma.InputJsonObject,
        endedAt: new Date(),
      },
    });
    return repaired.count === 1;
  }

  async fileInterruptedSpend(activityRecordId: string, spend: InterruptedSpend): Promise<number> {
    const closed = await this.prisma.agentSession.updateMany({
      where: { activityRecordId, status: 'active' },
      data: {
        status: 'failed',
        tokensInput: spend.usage.inputTokens,
        tokensOutput: spend.usage.outputTokens,
        tokensCachedInput: spend.usage.cachedInputTokens ?? null,
        errorMessage: spend.errorMessage,
        endedAt: new Date(),
      },
    });
    return closed.count;
  }
}

// The harness's own session id and its transcript files, as the run reported
// them (run-analysis-service 2.2). Absent: left NULL.
function harnessSessionOf(result: EndSessionParams) {
  return {
    ...(result.providerSessionId !== undefined &&
      result.providerSessionId !== '' && { providerSessionId: result.providerSessionId }),
    ...(result.transcriptFiles !== undefined && { transcriptFiles: result.transcriptFiles }),
  };
}

// How the harness run ended and its turn count (cr-diagnosis-finds-the-cause 2.1). The row opened
// with neither, so absent and null both file NULL; `stop_reason` is VARCHAR(64), bounded here.
function runEndOf(result: EndSessionParams) {
  return {
    stopReason: result.stopReason == null ? null : result.stopReason.slice(0, 64),
    numTurns: result.numTurns ?? null,
  };
}

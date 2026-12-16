// A feature's hosted session recorded the way a CR's headless run is
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4b): one
// `agent_sessions` row per time the session is held, its turns in
// `agent_turns` and its model requests in `model_requests`, priced, all under
// the feature's owner. A CR ticket's hosted session keeps today's record — the
// session result on its activity record — so no CR's cost view changes.
//
// The turns come from the events the relay drains (`SessionTurnFold`); the
// requests from the harness's own record once the session has closed. Written
// when the session stops being held — closed, parked, or ended on its own —
// so a crash of the api loses the trace of the prompts since it was opened,
// never the transcript, which the log already holds.
//
// Best-effort throughout, as every trace write is: a failed write is logged
// and never fails, stops or leaks a session.

import type { Logger } from 'pino';

import type { FeatureRunOwner } from '../../../../change-requests/core/domain/run-owner.js';
import { env } from '../../../../env.js';
import { getProviderRegistry } from '../../../../models/core/ports/ProviderRegistry.port.js';
import type {
  AgentSession,
  AgentSessionResult,
  SessionEventBody,
} from '../../../core/ports/AgentSessionRunner.port.js';
import { getSessionTracker } from '../../../core/ports/SessionTracker.port.js';
import { priceRun } from '../pricing/price-run.js';
import { recordAgentTrace } from '../trace/recordAgentTrace.js';

import { SessionTurnFold } from './session-turns.js';

export interface FeatureRunInput {
  owner: FeatureRunOwner;
  agentId: string;
  model: string;
  authMode: 'subscription' | 'api_key' | 'none';
  // The subscription the session's spend counts against, from its harness and auth mode
  // (`sessionSubscriptionOf`, tokens-and-cost-everywhere 6.1); null on a key route or no route.
  subscriptionId: string | null;
  // Where the session works and what it may read outside it: the audit of
  // each turn flags a write anywhere else.
  cwd: string;
  readOnlyDirs: string[];
  correlationId: string | null;
}

export class FeatureRunRecorder {
  private readonly fold = new SessionTurnFold();
  private readonly startedAt = Date.now();
  private sessionRow: Promise<string | undefined> | undefined;
  private finished = false;

  constructor(
    private readonly input: FeatureRunInput,
    private readonly logger: Logger,
  ) {}

  // Opens the session's row. Called once, as the session opens.
  start(): void {
    this.sessionRow ??= this.begin();
  }

  observe(body: SessionEventBody): void {
    this.fold.observe(body);
  }

  // Once per time the session was held. `result` is the provider's terminal
  // result when the session ended on its own; a close or a park has none.
  async finish(session: AgentSession, result?: AgentSessionResult): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    const agentSessionId = await this.sessionRow;
    if (agentSessionId === undefined) return;
    const { owner } = this.input;
    try {
      const recorded = (await session.recordedRequests?.()) ?? null;
      const spent = this.fold.spent();
      const harnessCost = spent?.costUsd ?? result?.totalCostUsd ?? null;
      const priced = await priceRun({
        requests: recorded?.requests,
        harnessCost,
        route: recorded?.route ?? null,
        authMode: this.input.authMode,
        log: this.logger,
      });
      const requests = priced?.requests ?? recorded?.requests;
      const modelEntryId = await this.entryIdOf(this.input.model);
      await recordAgentTrace({
        agentSessionId,
        owner,
        correlationId: this.input.correlationId,
        turns: this.fold.turns(),
        ...(requests !== undefined && { requests }),
        modelEntryId,
        // The harness is not on this recorder's input (`HostedSessions`
        // knows it and does not pass it), so the trace names the model only.
        model: this.input.model,
        captureContent: env.CAPTURE_AGENT_CONTENT,
        audit: { worktreePath: this.input.cwd, additionalDirectories: this.input.readOnlyDirs },
      });
      await getSessionTracker().endSession(agentSessionId, {
        status: result?.resultSubtype?.startsWith('error') === true ? 'failed' : 'success',
        durationMs: Date.now() - this.startedAt,
        tokenUsage: spent?.usage ?? result?.usage ?? null,
        estimatedCost: priced === null ? harnessCost : priced.costUsd,
        model: this.input.model,
        ...(result?.answeredModel !== undefined && { answeredModel: result.answeredModel }),
        // D15: the route the session's record names (none for Claude, which
        // keeps no record) and the entry its model key names.
        provider: recorded?.route ?? null,
        modelEntryId,
        errorMessage: null,
      });
    } catch (error) {
      this.logger.warn(
        { ownerFeature: owner.feature, ownerId: owner.id, agentSessionId, error },
        'agent_session.feature_run.record_failed',
      );
    }
  }

  // The model entry the session ran, read once per time it is held. A hosted
  // session is opened with its model key, not its agent's row, so the entry is
  // the one that key names (`<provider>/<served name>`); a Claude model names
  // none. Rows that cannot be read file null and never stop the record.
  private async entryIdOf(model: string): Promise<string | null> {
    try {
      const entry = await getProviderRegistry().entry(model);
      return entry?.id ?? null;
    } catch (error) {
      this.logger.warn(
        { ownerFeature: this.input.owner.feature, ownerId: this.input.owner.id, error },
        'agent_session.feature_run.entry_unreadable',
      );
      return null;
    }
  }

  private async begin(): Promise<string | undefined> {
    const { owner, agentId } = this.input;
    try {
      // The hosted session's auth mode, on the row it opens (CR-17, D4).
      const { id } = await getSessionTracker().startSession({
        agentId,
        owner,
        authMode: this.input.authMode,
        // The hosted session knows its link at open: it writes it (6.1).
        subscriptionId: this.input.subscriptionId,
      });
      return id;
    } catch (error) {
      this.logger.warn(
        { ownerFeature: owner.feature, ownerId: owner.id, error },
        'agent_session.feature_run.start_failed',
      );
      return undefined;
    }
  }
}

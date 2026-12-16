// Fold the session log into a timeline the component renders
// (`_plans/agent-session`, Phase B).
//
// The old reducer kept `messages`, `tools` and `pendingQuestions` in three
// separate lists and re-merged them by an invented `order` counter — which is
// why the feed showed only the agent's half and why a question card had no
// place in the conversation. Here there is ONE ordered list, and stateful
// things (a question batch, a tool step, a permission prompt, a streaming
// message) merge into a single item by their `refId`, so a card updates in
// place instead of stacking rows.
//
// Pure: no React, no socket. The detail level is a filter over the result,
// not a different fold — switching is instant and the log is untouched.

import type {
  ActPreview,
  ActUndo,
  OwnerAnswerItemWire,
  SessionEvent,
  SessionStatus,
} from '@rogo/api-schemas';

import { purposeEventView } from '../conversation/purposeEvents';

// ── Timeline items ──────────────────────────────────────────────────────────

export interface OwnerTextItem {
  readonly kind: 'owner.text';
  readonly id: string;
  readonly seq: number;
  readonly turnId: string;
  readonly ts: string;
  readonly text: string;
  // Set while this row is the composer's optimistic echo — the server has not
  // confirmed it yet, so it renders muted and is replaced (not duplicated)
  // when the real event lands.
  readonly unconfirmed: boolean;
  // The client's echo key (`clientId`), when it sent one: a base conversation matches its own
  // optimistic row and its retry to it (02-base-conversation, U2).
  readonly localId?: string;
  // Typed while a question batch was open, so the base holds it until that batch closes (02,
  // "held"). Set only while the batch is still open; once it closes the row is a plain message.
  readonly held?: { readonly batchRefId: string };
}

export interface OwnerAnswerItem {
  readonly kind: 'owner.answer';
  readonly id: string;
  readonly seq: number;
  readonly turnId: string;
  readonly ts: string;
  readonly questionBatchId: string;
  // Already resolved against the question batch, so the row reads
  // "B — Backfill everyone" rather than an option id.
  readonly lines: readonly string[];
  // The answers as sent, by question, so a folded question set can show each
  // question's own answer after a reload (stage 2, chunk 4f).
  readonly answers: readonly { questionId: string; optionId?: string; text?: string }[];
}

export interface AgentTextItem {
  readonly kind: 'agent.text';
  readonly id: string;
  readonly seq: number;
  readonly turnId: string;
  readonly ts: string;
  readonly refId: string;
  readonly text: string;
  readonly streaming: boolean;
}

export interface QuestionOption {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
}

export interface Question {
  readonly id: string;
  readonly question: string;
  readonly context?: string;
  readonly location?: string;
  readonly options?: readonly QuestionOption[];
  readonly suggested?: string;
  // A run's ask of the person (_plans/mvp-rework/05-asking-the-person.md): a task's steps and what
  // to tell back, and the judge's mark on the item.
  readonly kind?: 'question' | 'task';
  readonly steps?: readonly string[];
  readonly expect?: string;
  readonly mark?: 'ask' | 'overruled' | 'not_checked';
  readonly judgeReason?: string;
  readonly reply?: string;
}

export interface QuestionsItem {
  readonly kind: 'questions';
  readonly id: string;
  readonly seq: number;
  readonly turnId: string;
  readonly ts: string;
  readonly refId: string;
  readonly questions: readonly Question[];
  readonly status: 'asked' | 'partially_answered' | 'answered' | 'dismissed';
  // Question ids the owner has answered — the card's progress, and what a
  // reload restores instead of re-asking.
  readonly answered: readonly string[];
}

export interface PermissionItem {
  readonly kind: 'permission';
  readonly id: string;
  readonly seq: number;
  readonly turnId: string;
  readonly ts: string;
  readonly refId: string;
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly decision: 'allow' | 'deny' | null;
  readonly message?: string;
  readonly isAutomatic: boolean;
}

// An act a person asked for through the model (_plans/mvp-rework/11-rogo-toolsets.md, "Act tools:
// the card"): one card per approval request, its outcome merged in when `approval.decided` lands.
// The card itself reads the request again on mount (`ApprovalCard`), so an expiry shows without an
// event.
export interface ActItem {
  readonly kind: 'act';
  readonly id: string;
  readonly seq: number;
  readonly turnId: string;
  readonly ts: string;
  readonly refId: string;
  readonly toolset: string;
  readonly tool: string;
  readonly summary: string;
  readonly undo?: ActUndo;
  readonly preview?: ActPreview;
  readonly undoOf?: string;
  readonly undoneBy?: string;
}
export interface ApprovalItem {
  readonly kind: 'approval';
  readonly id: string;
  readonly seq: number;
  readonly turnId: string;
  readonly ts: string;
  readonly refId: string;
  readonly requestId: string;
  readonly toolset: string;
  readonly tool: string;
  readonly toolSays: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly reason: string;
  readonly policy: string;
  readonly preview?: ActPreview;
  // Null while the log says nothing of its outcome.
  readonly decided: ApprovalOutcome | null;
}

export interface ApprovalOutcome {
  readonly status: 'approved' | 'rejected' | 'withdrawn' | 'expired' | 'failed';
  // The deciding person's id as recorded; the card says "you" or "a person", never the id.
  readonly decidedBy: string | null;
  readonly resultCode?: 'done' | 'stale' | 'failed';
  readonly says?: string;
}

export interface ToolStep {
  readonly refId: string;
  readonly toolName: string;
  readonly category: 'read' | 'search' | 'write' | 'exec' | 'subagent';
  readonly label: string;
  readonly state: 'running' | 'ok' | 'error' | 'cancelled';
  readonly summary?: string;
  readonly durationMs?: number;
  // Live counter while the step runs (from the transient `tool.progress`).
  readonly elapsedMs?: number;
}

// ONE tool call, in the place it happened. Not folded into a per-turn
// receipt: this is a view of a Claude session, and in a Claude session a tool
// call is an event you can see, with what it was called with and what came
// back. Collapsing fourteen of them into "worked 326ms · ran 14" at the top of
// the thread is a summary of a conversation, not the conversation.
export interface ToolCallItem {
  readonly kind: 'tool';
  readonly id: string;
  readonly seq: number;
  readonly turnId: string;
  readonly ts: string;
  readonly refId: string;
  readonly toolName: string;
  readonly category: ToolStep['category'];
  readonly label: string;
  readonly state: ToolStep['state'];
  // What it was called with, and what came back.
  readonly input?: Record<string, unknown>;
  readonly output?: string;
  readonly durationMs?: number;
  readonly elapsedMs?: number;
}

// A centred, muted row in the owner's voice: "You revised the request (v3)".
export interface SystemRowItem {
  readonly kind: 'system';
  readonly id: string;
  readonly seq: number;
  readonly turnId: string;
  readonly ts: string;
  readonly text: string;
  readonly tone: 'neutral' | 'warning' | 'error';
  // A decision on a proposal the loaded window does not hold: the row stands for it.
  readonly proposalId?: string;
}

export interface DeliverableItem {
  readonly kind: 'deliverable';
  readonly id: string;
  readonly seq: number;
  readonly turnId: string;
  readonly ts: string;
  readonly deliverableType: string;
  readonly version: number;
}

// The model proposed values for some of its target's fields (target chat, 5.2): one item per
// proposal, its fields' decisions merged into it as they land.
export interface ProposalItem {
  readonly kind: 'proposal';
  readonly id: string;
  readonly seq: number;
  readonly turnId: string;
  readonly ts: string;
  readonly proposalId: string;
  // Field → proposed value, in the order the model gave them.
  readonly changes: Readonly<Record<string, unknown>>;
  readonly rationale: string;
  readonly decisions: readonly ProposalFieldDecision[];
  // `decided` once every field has a decision.
  readonly status: 'pending' | 'decided';
}

export interface ProposalFieldDecision {
  readonly field: string;
  readonly outcome: 'accepted' | 'dismissed';
}

// A purpose's own event (02-base-conversation, U2), folded by the web's purpose-event registry
// (`conversation/purposeEvents.ts`); events with one `refId` fold into one item. Only a registered
// event becomes an item at all.
export interface PurposeEventItem {
  readonly kind: 'purpose';
  readonly id: string;
  readonly seq: number;
  readonly turnId: string;
  readonly ts: string;
  readonly purpose: string;
  readonly name: string;
  readonly refId?: string;
  // What the registry's `fold` made of the events so far.
  readonly value: unknown;
}

export type TimelineItem =
  | OwnerTextItem
  | OwnerAnswerItem
  | AgentTextItem
  | QuestionsItem
  | PermissionItem
  | ApprovalItem
  | ActItem
  | ToolCallItem
  | SystemRowItem
  | DeliverableItem
  | ProposalItem
  | PurposeEventItem;

// ── Side state ──────────────────────────────────────────────────────────────

export interface DecisionRow {
  readonly id: string;
  readonly decision: string;
  readonly chosen: string;
  readonly reason: string;
  readonly source: 'owner' | 'code' | 'default' | 'carried';
}

export interface UsageSnapshot {
  readonly inputTokens: number;
  readonly outputTokens: number;
  // `null` = the run was billed and the provider did not report the amount
  // (dsh over a keyed route that sends no cost). Absent = the harness said
  // nothing. `0` = free. The header renders only a real number.
  readonly costUsd?: number | null;
  // The share of inputTokens a prompt cache served. Absent = not reported (unknown); 0 = measured
  // none (CR-17).
  readonly cachedInputTokens?: number;
  // The estimated share of costUsd, by the session's route (tokens-and-cost-everywhere 5.2).
  // Absent = a tick from before it, or no cost: the split is not known.
  readonly costEstimatedUsd?: number;
  readonly durationMs?: number;
}

export interface WaitingOn {
  readonly kind: 'question' | 'permission' | 'confirm' | 'approval';
  readonly refId: string;
}

export type DetailLevel = 'focus' | 'normal' | 'verbose';

export interface SessionProjection {
  readonly items: readonly TimelineItem[];
  readonly status: SessionStatus | 'unknown';
  readonly waitingOn: readonly WaitingOn[];
  readonly usage: UsageSnapshot | null;
  readonly decisions: readonly DecisionRow[];
  readonly deliverables: readonly { type: string; version: number }[];
  // Highest persisted seq seen — what a reconnect passes as its cursor.
  readonly lastSeq: number;
  readonly ended: boolean;
  readonly errorReason: string | null;
  // The `seq` of the event that ended it. A reopened session still has its old
  // terminal in the log — the log is append-only — so "is it over?" is
  // `terminalSeq > the seq we reopened at`, never `ended` alone.
  readonly terminalSeq: number;
  readonly paused: boolean;
  // Decision ids the owner has already confirmed or corrected, so the ledger
  // shows each assumption once and does not ask about it again.
  readonly settledAssumptions: readonly string[];
}

// ── The fold ────────────────────────────────────────────────────────────────

// Mutable twin of a TimelineItem while folding, so a later event can update an
// item in place by refId without rebuilding the list.
interface Draft {
  item: TimelineItem;
}

// The fold's working state. A class rather than a pile of closures because
// every rule below needs the same three indexes — insertion order, the
// refId map that makes "merge, don't stack" work, and the per-turn receipt.
class Fold {
  private readonly order: Draft[] = [];
  private readonly byRef = new Map<string, Draft>();

  private readonly decisions = new Map<string, DecisionRow>();
  private readonly deliverables: { type: string; version: number }[] = [];

  private status: SessionProjection['status'] = 'unknown';
  private waitingOn: readonly WaitingOn[] = [];
  private usage: UsageSnapshot | null = null;
  private lastSeq = 0;
  private ended = false;
  private terminalSeq = 0;
  private errorReason: string | null = null;
  private paused = false;
  private readonly settledAssumptions = new Set<string>();

  apply(event: SessionEvent): void {
    if (event.seq > this.lastSeq) this.lastSeq = event.seq;
    switch (event.kind) {
      case 'owner.text': {
        this.ownerText(event);
        break;
      }
      case 'owner.answer': {
        this.ownerAnswer(event);
        break;
      }
      case 'agent.text': {
        this.agentText(event);
        break;
      }
      case 'agent.text.delta': {
        this.agentDelta(event);
        break;
      }
      case 'agent.questions': {
        this.questions(event);
        break;
      }
      case 'permission.requested': {
        this.permissionRequested(event);
        break;
      }
      case 'permission.decided': {
        this.permissionDecided(event);
        break;
      }
      case 'approval.requested': {
        this.approvalRequested(event);
        break;
      }
      case 'approval.decided': {
        this.approvalDecided(event);
        break;
      }
      case 'act.completed': {
        this.actCompleted(event);
        break;
      }
      case 'tool.started': {
        this.toolStarted(event);
        break;
      }
      case 'tool.progress': {
        this.updateTool(event.refId, (tool) => ({ ...tool, elapsedMs: event.elapsedMs }));
        break;
      }
      case 'tool.ended': {
        this.toolEnded(event);
        break;
      }
      case 'tool.run.summary': {
        // The model's own receipt for a run of calls. A note in the thread,
        // not a thing that swallows the calls it describes.
        this.push({
          ...envelope(event),
          kind: 'system',
          text: event.summary,
          tone: 'neutral',
        });
        break;
      }
      case 'deliverable.submitted': {
        this.deliverable(event);
        break;
      }
      case 'deliverable.drafted': {
        // A draft in progress. Nothing renders it yet (stage 2 chunk 4f does);
        // it must not fall through to the owner-edit row below.
        break;
      }
      case 'decision.recorded': {
        const row = parseDecision(event.decision);
        if (row !== null) this.decisions.set(row.id, row);
        break;
      }
      case 'owner.override': {
        // Both halves of the ledger control land here: a correction and a
        // confirmation are the same event, and both settle the row.
        this.settledAssumptions.add(event.decisionId);
        this.push({
          ...envelope(event),
          kind: 'system',
          text: ownerEditText(event),
          tone: 'neutral',
        });
        break;
      }
      case 'system.note': {
        this.push({
          ...envelope(event),
          kind: 'system',
          text: event.text,
          tone: NOTE_TONE.get(event.level) ?? 'neutral',
        });
        break;
      }
      case 'session.status': {
        this.sessionStatus(event);
        break;
      }
      case 'target.proposal': {
        this.proposal(event);
        break;
      }
      case 'target.proposal.decided': {
        this.proposalDecided(event);
        break;
      }
      case 'usage.tick': {
        // Replaces, never accumulates.
        this.usage = {
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
          ...(event.cachedInputTokens !== undefined && {
            cachedInputTokens: event.cachedInputTokens,
          }),
          ...(event.costUsd !== undefined && { costUsd: event.costUsd ?? null }),
          ...(event.costEstimatedUsd !== undefined && { costEstimatedUsd: event.costEstimatedUsd }),
          ...(event.durationMs !== undefined && { durationMs: event.durationMs }),
        };
        break;
      }
      // A purpose's event folds through the web's purpose-event registry (U2); one nobody
      // registered renders nothing.
      case 'purpose.event': {
        this.purposeEvent(event);
        break;
      }
      // A record change outside a session tells the page to read its record again: not a row.
      case 'conversation.changed': {
        break;
      }
      // The owner's edits made outside the composer — each a turn the agent must acknowledge,
      // rendered as a centred row in the owner's voice. Named one by one: nothing falls back to
      // this row any more (U2).
      case 'owner.document.revised':
      case 'attachment.added':
      case 'attachment.removed':
      case 'session.meta.changed':
      case 'owner.confirm': {
        this.ownerEdit(event);
        break;
      }
      default: {
        // A kind this web does not know (an api newer than the page) renders nothing; it used to
        // become an empty owner-edit row.
        break;
      }
    }
  }

  private ownerEdit(event: SessionEvent): void {
    this.push({
      ...envelope(event),
      kind: 'system',
      text: ownerEditText(event),
      tone: 'neutral',
    });
  }

  result(): SessionProjection {
    return {
      items: this.order.map((draft) => this.resolved(draft.item)),
      status: this.status,
      waitingOn: this.waitingOn,
      usage: this.usage,
      decisions: [...this.decisions.values()],
      deliverables: this.deliverables,
      lastSeq: this.lastSeq,
      ended: this.ended,
      errorReason: this.errorReason,
      terminalSeq: this.terminalSeq,
      paused: this.paused,
      settledAssumptions: [...this.settledAssumptions],
    };
  }

  // A held message stays held only while its batch is open. Its batch not in the window: nothing
  // "above" to wait for, so it reads as a plain message.
  private resolved(item: TimelineItem): TimelineItem {
    if (item.kind !== 'owner.text' || item.held === undefined) return item;
    const batch = this.byRef.get(item.held.batchRefId)?.item;
    if (batch?.kind === 'questions' && batchIsOpen(batch)) return item;
    return {
      kind: 'owner.text',
      id: item.id,
      seq: item.seq,
      turnId: item.turnId,
      ts: item.ts,
      text: item.text,
      unconfirmed: item.unconfirmed,
      ...(item.localId !== undefined && { localId: item.localId }),
    };
  }

  // ── Per-kind rules ────────────────────────────────────────────────────────

  private ownerText(event: Extract<SessionEvent, { kind: 'owner.text' }>): void {
    this.push({
      ...envelope(event),
      kind: 'owner.text',
      text: event.text,
      // A pending optimistic row carries the same clientId; the hook drops it
      // when the real event arrives, so seq 0 here IS the optimistic one.
      unconfirmed: event.seq === 0,
      ...(event.clientId !== undefined && { localId: event.clientId }),
      ...(event.held !== undefined && { held: { batchRefId: event.held.batchRefId } }),
    });
  }

  // Folded by the purpose's registered view; merged by `refId`, so a record's later events update
  // its one row. Unregistered, or a fold that returns null: no row.
  private purposeEvent(event: Extract<SessionEvent, { kind: 'purpose.event' }>): void {
    const view = purposeEventView(event.purpose, event.name);
    if (view === undefined) return;
    const ref =
      event.refId === undefined
        ? undefined
        : `purpose:${event.purpose}:${event.name}:${event.refId}`;
    const existing = ref === undefined ? undefined : this.byRef.get(ref);
    if (existing?.item.kind === 'purpose') {
      const value = view.fold(event.payload, existing.item.value);
      if (value !== null) existing.item = { ...existing.item, value };
      return;
    }
    const value = view.fold(event.payload);
    if (value === null) return;
    this.push(
      {
        ...envelope(event),
        kind: 'purpose',
        purpose: event.purpose,
        name: event.name,
        ...(event.refId !== undefined && { refId: event.refId }),
        value,
      },
      ref,
    );
  }

  private ownerAnswer(event: Extract<SessionEvent, { kind: 'owner.answer' }>): void {
    const draft = this.byRef.get(event.questionBatchId);
    const batch = draft?.item;
    this.push({
      ...envelope(event),
      kind: 'owner.answer',
      questionBatchId: event.questionBatchId,
      lines: event.answers.map((answer) => answerLine(answer, batch)),
      answers: event.answers.map((answer) => ({
        questionId: answer.questionId,
        ...(answer.optionId !== undefined && { optionId: answer.optionId }),
        ...(answer.text !== undefined && { text: answer.text }),
      })),
    });
    // Mark the card's progress so it reads as history, not as pending.
    if (draft === undefined || batch?.kind !== 'questions') return;
    const answered = new Set(batch.answered);
    for (const answer of event.answers) answered.add(answer.questionId);
    draft.item = { ...batch, answered: [...answered] };
  }

  private agentText(event: Extract<SessionEvent, { kind: 'agent.text' }>): void {
    const next: AgentTextItem = {
      ...envelope(event),
      kind: 'agent.text',
      refId: event.refId,
      text: event.text,
      streaming: event.state === 'streaming',
    };
    const existing = this.byRef.get(event.refId);
    if (existing?.item.kind === 'agent.text') existing.item = next;
    else this.push(next, event.refId);
  }

  private agentDelta(event: Extract<SessionEvent, { kind: 'agent.text.delta' }>): void {
    const existing = this.byRef.get(event.refId);
    if (existing?.item.kind === 'agent.text') {
      existing.item = { ...existing.item, text: existing.item.text + event.delta, streaming: true };
      return;
    }
    this.push(
      {
        ...envelope(event),
        kind: 'agent.text',
        refId: event.refId,
        text: event.delta,
        streaming: true,
      },
      event.refId,
    );
  }

  private questions(event: Extract<SessionEvent, { kind: 'agent.questions' }>): void {
    const questions = event.questions
      .map((raw) => parseQuestion(raw))
      .filter((question): question is Question => question !== null);
    const existing = this.byRef.get(event.refId);
    // Same card, new status — never a second row.
    if (existing?.item.kind === 'questions') {
      existing.item = { ...existing.item, questions, status: event.status };
      return;
    }
    this.push(
      {
        ...envelope(event),
        kind: 'questions',
        refId: event.refId,
        questions,
        status: event.status,
        answered: [],
      },
      event.refId,
    );
  }

  private permissionRequested(
    event: Extract<SessionEvent, { kind: 'permission.requested' }>,
  ): void {
    this.push(
      {
        ...envelope(event),
        kind: 'permission',
        refId: event.refId,
        toolName: event.toolName,
        input: event.input,
        decision: null,
        isAutomatic: false,
      },
      event.refId,
    );
  }

  private permissionDecided(event: Extract<SessionEvent, { kind: 'permission.decided' }>): void {
    const existing = this.byRef.get(event.refId);
    if (existing?.item.kind !== 'permission') return;
    existing.item = {
      ...existing.item,
      decision: event.decision,
      isAutomatic: event.isAutomatic ?? false,
      ...(event.message !== undefined && { message: event.message }),
    };
  }

  // One card per request: a repeat of an identical call while it is pending is the same request,
  // so its event updates the card it already has.
  private approvalRequested(event: Extract<SessionEvent, { kind: 'approval.requested' }>): void {
    const existing = this.byRef.get(approvalRef(event.refId));
    if (existing?.item.kind === 'approval') return;
    this.push(
      {
        ...envelope(event),
        kind: 'approval',
        refId: event.refId,
        requestId: event.requestId,
        toolset: event.toolset,
        tool: event.tool,
        toolSays: event.toolSays,
        args: event.args,
        reason: event.reason,
        policy: event.policy,
        ...(event.preview !== undefined && { preview: event.preview }),
        decided: null,
      },
      approvalRef(event.refId),
    );
  }

  private actCompleted(event: Extract<SessionEvent, { kind: 'act.completed' }>): void {
    const next: ActItem = {
      ...envelope(event),
      kind: 'act',
      refId: event.refId,
      toolset: event.toolset,
      tool: event.tool,
      summary: event.summary,
      ...(event.undo !== undefined && { undo: event.undo }),
      ...(event.preview !== undefined && { preview: event.preview }),
      ...(event.undoOf !== undefined && { undoOf: event.undoOf }),
    };
    const key = `act:${event.refId}`;
    const found = this.byRef.get(key);
    if (found?.item.kind === 'act')
      found.item = {
        ...next,
        ...(found.item.undoneBy !== undefined && { undoneBy: found.item.undoneBy }),
      };
    else this.push(next, key);
    if (event.undoOf !== undefined) {
      const source = this.byRef.get(`act:${event.undoOf}`);
      if (source?.item.kind === 'act') source.item = { ...source.item, undoneBy: event.refId };
    }
  }

  // Its outcome merges into its card; a card older than the window gets one quiet row instead.
  private approvalDecided(event: Extract<SessionEvent, { kind: 'approval.decided' }>): void {
    const outcome: ApprovalOutcome = {
      status: event.status,
      decidedBy: event.decidedBy,
      ...(event.resultCode !== undefined && { resultCode: event.resultCode }),
      ...(event.says !== undefined && { says: event.says }),
    };
    const draft = this.byRef.get(approvalRef(event.refId));
    if (draft?.item.kind !== 'approval') {
      this.push({
        ...envelope(event),
        kind: 'system',
        text: `A request the assistant made was ${APPROVAL_WORDS.get(event.status) ?? event.status}`,
        tone: event.status === 'approved' ? 'neutral' : 'warning',
      });
      return;
    }
    draft.item = { ...draft.item, decided: outcome };
  }

  private toolStarted(event: Extract<SessionEvent, { kind: 'tool.started' }>): void {
    this.push(
      {
        ...envelope(event),
        kind: 'tool',
        refId: event.refId,
        toolName: event.toolName,
        category: event.category,
        label: event.label,
        state: 'running',
        ...(event.input !== undefined && { input: event.input }),
      },
      event.refId,
    );
  }

  private toolEnded(event: Extract<SessionEvent, { kind: 'tool.ended' }>): void {
    this.updateTool(event.refId, (tool) => ({
      ...tool,
      state: event.outcome,
      ...(event.summary !== undefined && { output: event.summary }),
      ...(event.durationMs !== undefined && { durationMs: event.durationMs }),
    }));
  }

  private deliverable(event: Extract<SessionEvent, { kind: 'deliverable.submitted' }>): void {
    this.deliverables.push({ type: event.deliverableType, version: event.version });
    this.push({
      ...envelope(event),
      kind: 'deliverable',
      deliverableType: event.deliverableType,
      version: event.version,
    });
  }

  private proposal(event: Extract<SessionEvent, { kind: 'target.proposal' }>): void {
    this.push(
      {
        ...envelope(event),
        kind: 'proposal',
        proposalId: event.proposalId,
        changes: event.changes,
        rationale: event.rationale,
        decisions: [],
        status: Object.keys(event.changes).length === 0 ? 'decided' : 'pending',
      },
      proposalRef(event.proposalId),
    );
  }

  // A field's decision merges into its proposal; a later decision on the same field replaces the
  // earlier one. A proposal older than the window gets one quiet row in its place.
  private proposalDecided(event: Extract<SessionEvent, { kind: 'target.proposal.decided' }>): void {
    const draft = this.byRef.get(proposalRef(event.proposalId));
    if (draft?.item.kind !== 'proposal') {
      this.push({
        ...envelope(event),
        kind: 'system',
        text: `You ${event.outcome} the proposed ${event.field}`,
        tone: 'neutral',
        proposalId: event.proposalId,
      });
      return;
    }
    const decisions = [
      ...draft.item.decisions.filter((d) => d.field !== event.field),
      { field: event.field, outcome: event.outcome },
    ];
    const fields = Object.keys(draft.item.changes);
    draft.item = {
      ...draft.item,
      decisions,
      status: fields.every((f) => decisions.some((d) => d.field === f)) ? 'decided' : 'pending',
    };
  }

  private sessionStatus(event: Extract<SessionEvent, { kind: 'session.status' }>): void {
    this.status = event.status;
    // The base's own statuses (02 S1) never empty an open batch: a message that lands while
    // questions are open is held, and the questions stay what the session waits on.
    this.waitingOn = BASE_STATUSES.has(event.status)
      ? (event.waitingOn ?? this.waitingOn)
      : (event.waitingOn ?? []);
    this.paused = event.status === 'paused';
    if (event.status === 'ended') {
      this.ended = true;
      this.terminalSeq = event.seq;
    }
    if (event.status === 'error') {
      this.errorReason = event.reason ?? 'session error';
      this.terminalSeq = event.seq;
    }
    // Anything the agent says AFTER a terminal means it is alive again — a
    // resumed session, or one the owner typed back into.
    if (event.status !== 'ended' && event.status !== 'error' && event.seq > this.terminalSeq) {
      this.ended = false;
      this.errorReason = null;
      this.terminalSeq = 0;
    }
  }

  // ── Indexing ──────────────────────────────────────────────────────────────

  private push(item: TimelineItem, refId?: string): Draft {
    const draft: Draft = { item };
    this.order.push(draft);
    if (refId !== undefined) this.byRef.set(refId, draft);
    return draft;
  }

  // A tool call is one item, merged by refId — started, progressed, ended.
  private updateTool(refId: string, update: (tool: ToolCallItem) => ToolCallItem): void {
    const draft = this.byRef.get(refId);
    if (draft?.item.kind !== 'tool') return;
    draft.item = update(draft.item);
  }
}

// A batch is open while it is neither answered nor dismissed and some question has no answer.
export function batchIsOpen(item: QuestionsItem): boolean {
  if (item.status === 'answered' || item.status === 'dismissed') return false;
  return item.questions.some((q) => !item.answered.includes(q.id));
}

// An approval card's key in the refId index (a request id could be any other row's refId).
function approvalRef(refId: string): string {
  return `approval:${refId}`;
}

// What happened to a request, in words: "approved", "not approved".
export const APPROVAL_WORDS: ReadonlyMap<ApprovalOutcome['status'], string> = new Map([
  ['approved', 'approved'],
  ['rejected', 'rejected'],
  ['withdrawn', 'withdrawn'],
  ['expired', 'left to expire'],
  ['failed', 'approved, but it did not go through'],
]);

// Proposal ids share the refId index with tool calls and messages; the prefix keeps them apart.
function proposalRef(proposalId: string): string {
  return `proposal:${proposalId}`;
}

const NOTE_TONE = new Map<string, SystemRowItem['tone']>([
  ['info', 'neutral'],
  ['warn', 'warning'],
  ['error', 'error'],
]);

// The four fields every timeline item copies off its event.
function envelope(event: SessionEvent): { id: string; seq: number; turnId: string; ts: string } {
  return { id: event.id, seq: event.seq, turnId: event.turnId, ts: event.ts };
}

// The statuses the base conversation writes on its own (02 S1): a delivered message landed, and a
// parked session is being opened again. Neither is the harness's word on what it waits on.
const BASE_STATUSES: ReadonlySet<SessionProjection['status']> = new Set(['received', 'reopening']);

export function projectSession(events: readonly SessionEvent[]): SessionProjection {
  const fold = new Fold();
  for (const event of events) fold.apply(event);
  return fold.result();
}

// "B — Backfill everyone": the option's LABEL, looked up in the batch this
// answer belongs to, so the log reads Q → A months later.
function answerLine(answer: OwnerAnswerItemWire, batch: TimelineItem | undefined): string {
  if (answer.optionId === undefined) return answer.text ?? '';
  if (batch?.kind !== 'questions') return answer.optionId;
  const question = batch.questions.find((q) => q.id === answer.questionId);
  const option = question?.options?.find((o) => o.id === answer.optionId);
  return option?.label ?? answer.optionId;
}

function ownerEditText(event: SessionEvent): string {
  switch (event.kind) {
    case 'owner.document.revised': {
      return `You revised the request (v${String(event.revision)})`;
    }
    case 'owner.override': {
      return `You corrected an assumption — ${event.answer}`;
    }
    case 'attachment.added': {
      return `You attached ${event.name}`;
    }
    case 'attachment.removed': {
      return 'You removed an attachment';
    }
    case 'session.meta.changed': {
      return areasText(event.areas) ?? `You renamed this to "${event.title ?? ''}"`;
    }
    case 'owner.confirm': {
      return CONFIRM_TEXT.get(event.action) ?? 'You responded';
    }
    default: {
      return '';
    }
  }
}

const CONFIRM_TEXT = new Map<string, string>([
  ['approve', 'You approved the assessment'],
  ['amend', 'You asked for changes'],
  ['conditions', 'You approved with conditions'],
]);

function areasText(areas: { added: string[]; removed: string[] } | undefined): string | undefined {
  if (areas === undefined) return undefined;
  const parts: string[] = [];
  if (areas.added.length > 0) parts.push(`+${areas.added.join(', ')}`);
  if (areas.removed.length > 0) parts.push(`−${areas.removed.join(', ')}`);
  return parts.length === 0 ? undefined : `You changed areas: ${parts.join(' ')}`;
}

// Wire questions are `unknown`-typed JSON (the log stays decoupled from the
// intake question schema), so narrow defensively and drop what does not fit.
// What a run's ask adds to a question (05-asking-the-person): a task's steps and what to tell
// back, and the judge's mark.
function askFieldsOf(
  raw: Record<string, unknown>,
): Pick<Question, 'kind' | 'steps' | 'expect' | 'mark' | 'judgeReason' | 'reply'> {
  const kind = raw['kind'];
  const mark = raw['mark'];
  const steps = raw['steps'];
  return {
    ...((kind === 'task' || kind === 'question') && { kind }),
    ...(Array.isArray(steps) && { steps: steps.filter((s): s is string => typeof s === 'string') }),
    ...(typeof raw['expect'] === 'string' && { expect: raw['expect'] }),
    ...((mark === 'ask' || mark === 'overruled' || mark === 'not_checked') && { mark }),
    ...(typeof raw['judgeReason'] === 'string' && { judgeReason: raw['judgeReason'] }),
    ...(typeof raw['reply'] === 'string' && { reply: raw['reply'] }),
  };
}

function parseQuestion(raw: Record<string, unknown>): Question | null {
  const id = raw['id'];
  const question = raw['question'];
  if (typeof id !== 'string' || typeof question !== 'string') return null;
  const options = parseOptions(raw['options']);
  return {
    id,
    question,
    ...(typeof raw['context'] === 'string' && { context: raw['context'] }),
    ...(typeof raw['location'] === 'string' && { location: raw['location'] }),
    ...(typeof raw['suggested'] === 'string' && { suggested: raw['suggested'] }),
    ...(options !== undefined && { options }),
    ...askFieldsOf(raw),
  };
}

function parseOptions(raw: unknown): readonly QuestionOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const options = raw
    .map((entry) => {
      if (typeof entry !== 'object' || entry === null) return null;
      const record = entry as Record<string, unknown>;
      if (typeof record['id'] !== 'string' || typeof record['label'] !== 'string') return null;
      return {
        id: record['id'],
        label: record['label'],
        ...(typeof record['detail'] === 'string' && { detail: record['detail'] }),
      };
    })
    .filter((option): option is QuestionOption => option !== null);
  return options.length === 0 ? undefined : options;
}

function parseDecision(raw: Record<string, unknown>): DecisionRow | null {
  if (typeof raw['id'] !== 'string') return null;
  const source = raw['source'];
  return {
    id: raw['id'],
    decision: typeof raw['decision'] === 'string' ? raw['decision'] : '',
    chosen: typeof raw['chosen'] === 'string' ? raw['chosen'] : '',
    reason: typeof raw['reason'] === 'string' ? raw['reason'] : '',
    source: source === 'owner' || source === 'code' || source === 'carried' ? source : 'default',
  };
}

// ── Detail level ────────────────────────────────────────────────────────────

// "Show me less so I can read it." A filter over the projection, NOT a
// different fold: switching is instant and the log is untouched.
//
//   Focus   — the conversation only. No tool calls at all.
//   Normal  — every tool call, one collapsed line each.
//   Verbose — the same, expanded (a render decision inside the row).
export function filterForLevel(
  items: readonly TimelineItem[],
  level: DetailLevel,
): readonly TimelineItem[] {
  return level === 'focus' ? items.filter((item) => item.kind !== 'tool') : items;
}

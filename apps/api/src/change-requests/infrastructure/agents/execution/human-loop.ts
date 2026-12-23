// Phase 9b — the human-loop agent is now NOTIFY-ONLY. It runs as a fast,
// normal activity: ensure a pending inbox ticket exists, fire the
// notification + `cr.human.requested` event, and return `success`. It does
// NOT wait and does NOT carry the verdict.
//
// The wait + the verdict live in the WORKFLOW (native Temporal): after this
// activity returns, the interpreter transitions the CR/phase to `blocked` and
// `await`s the `submitHumanVerdict` signal, whose payload carries the decision
// (see signals-queries.ts + the interpreter's human resolver). This replaces
// the old block→DB-ticket→activity-re-run "two-beat" with the idiomatic
// signal + `wf.condition` pattern.

import type { AgentContext, AgentResult } from '../../../../agent-execution/core/domain/agent.js';
import {
  isSessionKind,
  type TicketKind,
  type TicketSlot,
} from '../../../../agent-execution/core/domain/interactive-ticket.js';
import { agentConfigToExecutionProfile } from '../../../../agent-execution/core/domain/mapAgentToConfig.js';
import { getInteractiveTicketService } from '../../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import {
  getUserSessionLauncher,
  hasUserSessionLauncher,
} from '../../../../agent-execution/core/ports/UserSessionLauncher.port.js';
import { getLogger } from '../../../../logger.js';
import type { NotificationType } from '../../../../platform/core/domain/notification.js';
import { getFrozenSettings } from '../../../../platform/core/ports/FrozenSettings.port.js';
import { getNotificationService } from '../../../../platform/core/ports/NotificationService.port.js';
import { withRunContext } from '../../../../run-context.js';
import { getEventPublisher } from '../../../../shared/core/ports/EventPublisher.port.js';
import {
  crDocsDirRel,
  getDeliverableSpec,
  INSTRUCTIONS_MD,
  MARKER_FILES,
  RESULT_JSON,
  RESULT_MD,
  stepDirRel,
  stepFileRel,
  VERDICT_FORMAT_DOC,
} from '../../../core/deliverables/index.js';
import type { CrHumanRequestedData, WorkflowEvent } from '../../../core/domain/workflow.js';
import { getCrDocumentRetention } from '../../../core/ports/CrDocumentRetention.port.js';
import { getProducedDocumentRepository } from '../../../core/ports/ProducedDocumentRepository.port.js';
import { getPromptResolver } from '../../../core/ports/PromptResolver.port.js';
import { getWorkspace } from '../../../core/ports/Workspace.port.js';
import {
  contractForRun,
  outputSchemaSection,
  type StructuredContract,
} from '../../../core/structured-contract/index.js';

import { buildUserMessage } from './output-parsers.js';

// MVP recipient — no per-CR user assignment yet, so notifications target the
// dev-bypass operator (matches the AUTH_BYPASS stub user). Per-user routing is
// Phase 10.
const HUMAN_LOOP_RECIPIENT = 'dev-bypass-user';

export async function runHumanLoop(ctx: AgentContext, kind: TicketKind): Promise<AgentResult> {
  const tickets = getInteractiveTicketService();
  const slot: TicketSlot = {
    changeRequestId: ctx.changeRequestId,
    phaseId: ctx.phase?.phaseId ?? null,
    activityType: ctx.activityType,
    stepKey: ctx.stepKey,
  };

  // Idempotent: if a PENDING ticket already exists for this slot (Temporal
  // activity retry / replay), don't duplicate the ticket or the notification.
  // A resolved or cancelled one is history — this cycle gets a fresh ticket.
  const open = await tickets.findPendingForSlot(slot);
  if (open) {
    withRunContext({ ticketId: open.id }, () => {
      getLogger().debug({ kind: open.kind }, 'human_ticket.reused');
    });
    return notified(open.id, slot, open.promptSeed);
  }

  await supersedeEarlierAnswer(ctx);
  const promptSeed = isSessionKind(kind) ? await buildPromptSeed(ctx) : null;
  const created = await tickets.create({
    slot,
    activityRecordId: ctx.activityRecordId,
    kind,
    context: ctx,
    promptSeed,
    priorComments: ctx.reviewComments,
  });
  // The step now waits on a person (run-logging 9.2); the CR's ids come from the executor's frame.
  withRunContext({ ticketId: created.id }, () => {
    getLogger().info({ kind }, 'human_ticket.created');
  });
  // Both session kinds get the brief in the step folder (Rogo's store and the
  // worktree): an auto-session reads it as its seed, a user-session developer
  // reads it in their editor, written into their worktree on open.
  // Best-effort; see provisionWebSession.
  if (isSessionKind(kind)) {
    await provisionWebSession(ctx, promptSeed);
  }
  await getNotificationService().create({
    changeRequestId: ctx.changeRequestId,
    recipientUserId: HUMAN_LOOP_RECIPIENT,
    type: 'human_input_needed' satisfies NotificationType,
    severity: 'warning',
    title: `Human input needed: ${ctx.activityType}`,
    // Where to pick the step up depends on the kind, and the message says
    // exactly one place: the session Rogo already started, or the developer's
    // own editor with the brief written beside them.
    message: notificationMessage(ctx, kind),
  });
  await publishHumanRequested(ctx, created.id, kind);
  return notified(created.id, slot, promptSeed);
}

// A fresh ticket on a step folder that already holds an answer — the result or an end marker an
// earlier ticket for this slot got — would show it to the person as if it were this ticket's. The
// folder is reused whenever a person's step runs again at the same step key: Resume after a gate
// parked on an abandoned review (review-gate-robustness Phase 1), or after it exhausted its cycles.
// So the earlier answer moves to `superseded/<n>/` — in Rogo's store and the worktree, never a
// commit (_plans/cr-lands-as-one-commit.md 1.1): its old path keeps an empty revision (a removal,
// `ICrFolderExport.materialize`) and its file leaves the worktree. The reconciler reads only this
// ticket's attempt, so the earlier answer never answers it.
async function supersedeEarlierAnswer(ctx: AgentContext): Promise<void> {
  const stepDir = stepDirRel(ctx.changeRequestNumber, ctx.changeRequestSlug, ctx.stepKey);
  const held = await getProducedDocumentRepository().underPath(ctx.changeRequestId, `${stepDir}/`);
  const answerFiles = new Set([getDeliverableSpec(ctx.activityType).resultFile, ...MARKER_FILES]);
  const answer = held.filter(
    (doc) => doc.content !== '' && answerFiles.has(doc.path.slice(stepDir.length + 1)),
  );
  if (answer.length === 0) return;
  const attempts = new Set(
    held
      .map((doc) => /^superseded\/(\d+)\//.exec(doc.path.slice(stepDir.length + 1))?.[1])
      .filter((n) => n !== undefined),
  );
  const target = `${stepDir}/superseded/${String(attempts.size + 1)}`;
  const retention = getCrDocumentRetention();
  const crDocsDir = crDocsDirRel(ctx.changeRequestNumber, ctx.changeRequestSlug);
  const folder = getWorkspace().open({ worktreePath: ctx.worktreePath, crDocsDir });
  for (const doc of answer) {
    const name = doc.path.slice(stepDir.length + 1);
    const base = { changeRequestId: ctx.changeRequestId, activityRecordId: null };
    await retention.write({
      ...base,
      worktreePath: ctx.worktreePath,
      path: `${target}/${name}`,
      content: doc.content,
    });
    await retention.retain({ ...base, path: doc.path, content: '' });
    await folder.remove(doc.path.slice(crDocsDir.length + 1));
  }
  getLogger().info({ stepDir, moved: answer.length, to: target }, 'interactive.answer_superseded');
}

function notificationMessage(ctx: AgentContext, kind: TicketKind): string {
  const cr = `CR-${String(ctx.changeRequestNumber)}`;
  switch (kind) {
    case 'auto_session': {
      return `Open ${cr} in Rogo — the "${ctx.activityType}" session has started and is waiting for you.`;
    }
    case 'user_session': {
      return `Open ${cr} and pick up "${ctx.activityType}" in your own editor ("VS Code"). The brief is \`${INSTRUCTIONS_MD}\` in the step folder of your worktree; deliver with /rogo-verdict.`;
    }
    case 'human': {
      return `Resolve "${ctx.activityType}" for ${cr} in the UI.`;
    }
    // A run's ask is opened by `PersonAskService`, never here (05-asking-the-person).
    case 'ask': {
      return `Answer what "${ctx.activityType}" asks on ${cr} in the UI.`;
    }
  }
}

async function buildPromptSeed(ctx: AgentContext): Promise<string> {
  const systemPromptAppend = await getPromptResolver().resolve(ctx.activityType, ctx);
  const userMessage = buildUserMessage(ctx);
  return `${systemPromptAppend}\n\n---\n\n${userMessage}`;
}

// Make an interactive activity workable wherever the human picks it up — a hosted session, or
// their own VS Code on a dev worktree: write the activity prompt + context + the step's delivery
// contract into Rogo's store and the worktree's step folder. Never a commit
// (_plans/cr-lands-as-one-commit.md 1.1): a person's own worktree gets the folder written from the
// store (`ensureDevWorktree`). Best-effort throughout: a failure is logged, not fatal — the ticket
// still stands.
async function provisionWebSession(ctx: AgentContext, promptSeed: string | null): Promise<void> {
  if (promptSeed === null) return;
  try {
    // Per-step: the instructions live in THIS step's folder (the executor's
    // stepKey), beside where the session will write `result.md`.
    const stepDir = stepDirRel(ctx.changeRequestNumber, ctx.changeRequestSlug, ctx.stepKey);
    // The contract the person's `result.json` is described by, built for the change request's
    // frozen settings (settings-registry 5.1 / 5.2a): the schema in the brief states the caps it
    // started with. The reader is lazy: a contract that takes no setting never reads them.
    const contract =
      ctx.structuredContract === null
        ? null
        : await contractForRun(
            ctx.structuredContract,
            ctx.changeRequestId,
            (changeRequestId) => getFrozenSettings().read(changeRequestId),
            // A revise's brief asks for the revise envelope (obligation-list-review 3.2).
            {
              ...(ctx.stepParameters['findingProtocol'] === 2 && { findingProtocol: 2 as const }),
              ...(ctx.testSelection !== undefined && { testSelection: ctx.testSelection }),
              revise: (ctx.failedList?.length ?? 0) > 0,
            },
          );
    await getCrDocumentRetention().write({
      changeRequestId: ctx.changeRequestId,
      activityRecordId: null,
      worktreePath: ctx.worktreePath,
      path: `${stepDir}/${INSTRUCTIONS_MD}`,
      content: buildInstructions(ctx, promptSeed, contract),
    });
  } catch (error) {
    getLogger().warn(
      {
        changeRequestId: ctx.changeRequestId,
        activityType: ctx.activityType,
        err: error,
      },
      'interactive.web_session.provision_failed',
    );
  }
}

// The single file the session reads: the activity's own prompt + context
// (promptSeed), then exactly how to deliver the result back to Rogo — the
// result file in THIS step folder, written in place, never committed: Rogo
// reads it from the worktree (_plans/cr-lands-as-one-commit.md D6).
//
// The delivery is GATED on the operator saying so, and the brief says that
// twice — once up front, once over the hand-over block. An interactive step is
// worked WITH a person; a harness left to its own judgement treats "I have
// nothing left to do" as done, hands it over, and the step is over before they
// got a look at it. There is no undo: the file is the done-event, so the ask
// has to come before it, not after.
function buildInstructions(
  ctx: AgentContext,
  promptSeed: string,
  contract: StructuredContract | null,
): string {
  const deliverable = deliverableInstructions(ctx, contract);
  return `# Rogo activity: ${ctx.activityType}

Do this activity **with the operator** — engage them with the activity's own questions and
produce its output. Delivering the result is the LAST step only; don't lead with process.

**Never conclude this activity on your own.** When you believe the work is done, do not
deliver it: say what you produced, show the operator the result you would hand over, and
ask them outright whether to deliver it or keep working. Then wait for their answer. Their
explicit go-ahead is the only thing that unlocks the delivery step below — your own sense
that the work looks finished is not one, and neither is silence. If they raise anything,
fix it and ask again. Ending your turn to ask is correct and expected; ending the session
because you ran out of things to do is not.
${harnessSection(ctx)}
---

${promptSeed}

---

## Last step only — and only once the operator has said to deliver
Handing the file over ends this step: Rogo reads it and the workflow moves on. Nothing
here can be taken back, so do not start it until the operator has answered yes.

${deliverable.text}

Write it in two moves, so Rogo never reads half of it — \`${deliverable.path}.tmp\` first,
then:
\`\`\`bash
mv ${deliverable.path}.tmp ${deliverable.path}
\`\`\`
Rogo reads the file from this worktree and the workflow resumes. Never \`git add\`,
commit or push anything under \`_rogo/change-requests/\`: the folder is Rogo's own,
git ignores it, and a commit of it is refused. Do not reformat the files Rogo wrote.
`;
}

// Which harness to start, and the command that starts it (execution-profiles
// Phase 8, D3).
//
// THIS is the channel, not the deep link. `vscode://vscode-remote/ssh-remote+…`
// splits everything after the first `/` into authority + path and opens it as a
// folder — there is no command slot in the URL, so a link cannot say "start dsh
// here". The brief can, and it is already written beside the developer in the
// folder the link opens.
//
// Empty when the activity did not resolve to an own-editor mode: a step being
// worked in a hosted Rogo session has no command to run, and printing one would
// invite someone to run the activity twice.
function harnessSection(ctx: AgentContext): string {
  const { mode, harness, id, name } = ctx.agentConfig;
  if (mode !== 'user_session' || !hasUserSessionLauncher(harness)) return '';
  const profile = agentConfigToExecutionProfile(ctx.agentConfig, { id, description: name });
  const launch = getUserSessionLauncher(harness).launch(profile);
  return `
## Start ${launch.harnessName} here

This activity runs on **${launch.harnessName}**. From this folder:

\`\`\`bash
${launch.startCommand}
\`\`\`
`;
}

// What the step's result file IS (core/deliverables): a contract step's is
// `result.json` — the contract's submit payload, the same bytes the hosted
// submit tool would have carried, validated by the same schema and gate when
// the reconciler finalizes it — and every other step's is `result.md`. `contract` is the step's
// contract as this run takes it (`contractForRun`); null for a step without one.
function deliverableInstructions(
  ctx: AgentContext,
  contract: StructuredContract | null,
): { path: string; text: string } {
  const at = (file: string) =>
    stepFileRel(ctx.changeRequestNumber, ctx.changeRequestSlug, ctx.stepKey, file);
  if (contract === null) {
    const path = at(RESULT_MD);
    return {
      path,
      text: `Write \`${path}\` with EXACTLY this shape (the first line is parsed):\n\n${VERDICT_FORMAT_DOC}`,
    };
  }
  const path = at(RESULT_JSON);
  return {
    path,
    text: `Write \`${path}\`: a JSON document that is the \`${contract.submitTool}\` payload — nothing else in the file. Rogo validates it against the schema below and the contract's own rules when it reads the file; an invalid file leaves the step pending with the reasons on record.\n\n${outputSchemaSection(contract, 'file')}`,
  };
}

// The task has been announced and is now OWED by someone else: the record
// says `waiting` — never `success` — until the reconciler finds the step's
// result in the store and projects the verdict.
function notified(ticketId: string, slot: TicketSlot, prompt: string | null): AgentResult {
  const waitingFor = slot.activityType;
  return {
    status: 'waiting',
    // Phase 10 — the workflow awaits THIS slot's verdict; nothing is
    // pre-classified any more.
    waiting: { ticketId, slot },
    outputData: {
      shape: 'human_task',
      summary: `Waiting on human verdict for ${waitingFor}`,
      ticketId,
      waitingFor,
      // The step's real input, so the UI has the prompt the session opens
      // with instead of the workflow's plumbing args (see HumanTaskOutput).
      prompt,
    },
    artifacts: [],
    session: { tokenUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, estimatedCost: 0 },
  };
}

async function publishHumanRequested(
  ctx: AgentContext,
  ticketId: string,
  kind: TicketKind,
): Promise<void> {
  const phaseId = ctx.phase?.phaseId ?? null;
  const data: CrHumanRequestedData = {
    ticketId,
    activityType: ctx.activityType,
    phaseId,
    kind,
    activityRecordId: ctx.activityRecordId,
  };
  const event: WorkflowEvent = {
    type: 'cr.human.requested',
    correlationId: ctx.correlationId,
    changeRequestId: ctx.changeRequestId,
    occurredAt: new Date().toISOString(),
    data: data as unknown as Record<string, unknown>,
    ...(phaseId !== null && { phaseId }),
  };
  await getEventPublisher().publish(event);
}

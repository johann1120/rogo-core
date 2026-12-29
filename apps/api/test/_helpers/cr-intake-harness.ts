// Change request intake wired over its fakes, for the integration harness
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e): its
// store and checkouts in memory, a session host that records what it is told
// and runs the session's tools as a model would, and a launcher that runs a
// headless intake in-process on the Null agent. The store is registered
// behind the Dashboard's signal, as the api and the worker wire it (stage 3,
// 6b); `store` is the fake under it, for a spec to seed and read.

import { AsyncLocalStorage } from 'node:async_hooks';
import pino from 'pino';
import { purposeJoinRule } from '../../src/agent-execution/core/conversations/access.js';
import { registerConversationPurpose } from '../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import type {
  FeatureParkHandler,
  OpenHostedSessionInput,
  SessionHost,
  SessionParkReason,
} from '../../src/agent-execution/core/ports/SessionHost.port.js';
import {
  registerSessionHost,
  resetSessionHost,
} from '../../src/agent-execution/core/ports/SessionHost.port.js';
import {
  registerSessionJoinRule,
  resetSessionJoinRules,
} from '../../src/agent-execution/core/ports/SessionJoinRule.port.js';
import type {
  OwnerAnswer,
  OwnerAnswerItem,
  SessionEventBody,
  SessionToolContext,
} from '../../src/agent-execution/core/ports/session-tools.js';
import { crIntakeContract } from '../../src/change-requests/core/cr-intake/contract.js';
import type {
  HeadlessIntakeInput,
  HeadlessIntakeResult,
} from '../../src/change-requests/core/cr-intake/headless-run.js';
import { runHeadlessIntake } from '../../src/change-requests/core/cr-intake/headless-run.js';
import {
  IntakeService,
  registerIntakeService,
  resetIntakeService,
} from '../../src/change-requests/core/cr-intake/IntakeService.js';
import { FakeIntakeCheckouts } from '../../src/change-requests/core/cr-intake/ports/__fakes__/FakeIntakeCheckouts.js';
import { FakeIntakeStore } from '../../src/change-requests/core/cr-intake/ports/__fakes__/FakeIntakeStore.js';
import {
  registerHeadlessIntakeLauncher,
  resetHeadlessIntakeLauncher,
} from '../../src/change-requests/core/cr-intake/ports/HeadlessIntakeLauncher.port.js';
import {
  registerIntakeCheckouts,
  resetIntakeCheckouts,
} from '../../src/change-requests/core/cr-intake/ports/IntakeCheckouts.port.js';
import {
  registerIntakePrompts,
  resetIntakePrompts,
} from '../../src/change-requests/core/cr-intake/ports/IntakePrompts.port.js';
import {
  registerIntakeStore,
  resetIntakeStore,
} from '../../src/change-requests/core/cr-intake/ports/IntakeStore.port.js';
import { buildIntakePurpose } from '../../src/change-requests/core/cr-intake/purpose.js';
import { CR_INTAKE_FEATURE } from '../../src/change-requests/core/cr-intake/run.js';
import { SignallingIntakeStore } from '../../src/change-requests/core/cr-intake/SignallingIntakeStore.js';
import {
  registerFeatureHeadlessRuns,
  resetFeatureHeadlessRuns,
} from '../../src/change-requests/core/ports/FeatureHeadlessRuns.port.js';
import {
  registerFeatureContract,
  resetFeatureContracts,
} from '../../src/change-requests/core/structured-contract/index.js';
import { AgentFeatureHeadlessRuns } from '../../src/change-requests/infrastructure/agents/execution/feature-headless-runs.js';
import type { WorkSignal } from '../../src/dispatch/core/ports/WorkSignal.port.js';
import { getSubjectCustomers } from '../../src/platform/core/ports/SubjectCustomers.port.js';
import { FakeWorkSignal } from '../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import { findHostedTool } from '../../src/shared/core/ports/__fakes__/session-tool-invocation.js';

interface PendingAsk {
  callId: string;
  questionIds: string[];
  resolve: (answer: OwnerAnswer) => void;
}

// A session host that holds no model. It records every open, message, answer
// and close, and lets a spec play the analyst: `call` runs one of the
// session's tools as the model would, with an owner dialogue that waits for
// `answer` — or, when the session parks, returns pending.
export class RecordingSessionHost implements SessionHost {
  readonly opened: OpenHostedSessionInput[] = [];
  // `queue` is true for a message sent 'next' (today's `queue: true`, or the priority itself);
  // `priority` is what the caller asked for, when it did (02-base-conversation, A3).
  readonly sent: { key: string; text: string; queue: boolean; priority?: 'now' | 'next' }[] = [];
  readonly answered: { key: string; callId: string; answers: OwnerAnswerItem[] }[] = [];
  readonly emitted: { key: string; event: SessionEventBody }[] = [];
  readonly closed: string[] = [];
  // Where an event the session or its owner emits is also written, as the real host's relay
  // writes the transcript (the integration harness sets it to the session log).
  transcript: ((key: string, event: SessionEventBody) => Promise<void>) | undefined;
  private readonly live = new Map<string, OpenHostedSessionInput>();
  private readonly texts: { key: string; text: string }[] = [];
  private readonly pending = new Map<string, PendingAsk>();
  private readonly handlers = new Map<string, FeatureParkHandler>();
  private calls = 0;
  // What `call` tells a tool its host's MCP client waits for one call (a spec of a capped wait).
  callCeilingMs: number | undefined;

  resumes = false;

  open(input: OpenHostedSessionInput): Promise<{ sessionId: string; resumed: boolean }> {
    this.opened.push(input);
    this.texts.push({ key: input.key, text: input.params.initialPrompt });
    this.live.set(input.key, input);
    return Promise.resolve({
      sessionId: `session-${String(this.opened.length)}`,
      resumed: this.resumes,
    });
  }

  send(
    key: string,
    text: string,
    opts: { priority?: 'now' | 'next'; queue?: boolean } = {},
  ): Promise<'sent' | 'parked'> {
    if (!this.live.has(key)) return Promise.resolve('parked');
    const priority = opts.priority ?? (opts.queue === true ? 'next' : undefined);
    this.texts.push({ key, text });
    this.sent.push({
      key,
      text,
      queue: priority === 'next',
      ...(opts.priority !== undefined && { priority: opts.priority }),
    });
    return Promise.resolve('sent');
  }

  answer(key: string, callId: string, answers: OwnerAnswerItem[]): Promise<'delivered' | 'parked'> {
    const ask = this.pending.get(`${key}|${callId}`);
    if (!this.live.has(key) || ask === undefined) return Promise.resolve('parked');
    this.answered.push({ key, callId, answers });
    this.pending.delete(`${key}|${callId}`);
    ask.resolve({ pending: false, answers });
    return Promise.resolve('delivered');
  }

  async emit(key: string, event: SessionEventBody): Promise<void> {
    this.emitted.push({ key, event });
    await this.transcript?.(key, event);
  }

  readonly interrupts: string[] = [];

  interrupt(key: string): Promise<void> {
    this.interrupts.push(key);
    return Promise.resolve();
  }

  close(key: string): Promise<void> {
    this.closed.push(key);
    this.stop(key);
    return Promise.resolve();
  }

  forget(): Promise<void> {
    return Promise.resolve();
  }

  isOpen(key: string): boolean {
    return this.live.has(key);
  }

  onParked(feature: string, handler: FeatureParkHandler): void {
    this.handlers.set(feature, handler);
  }

  // The session stops holding a process, as the host parks one: a waiting ask
  // returns pending, and the feature's handler is told.
  async park(key: string, why: SessionParkReason): Promise<void> {
    this.stop(key);
    const feature = key.slice(0, key.indexOf(':'));
    await this.handlers.get(feature)?.(key, why);
  }

  // Every text the key's sessions were given, in order: each open's first prompt, then each send.
  given(key: string): string[] {
    return this.texts.filter((row) => row.key === key).map((row) => row.text);
  }

  // Waits for the background open a first message starts.
  async untilOpen(key: string): Promise<void> {
    for (let i = 0; i < 200 && !this.live.has(key); i += 1)
      await new Promise((resolve) => setImmediate(resolve));
    if (!this.live.has(key)) throw new Error(`no session opened for ${key}`);
  }

  // The latest open of the key: what the session was told.
  lastOpen(key: string): OpenHostedSessionInput {
    const found = this.opened.findLast((input) => input.key === key);
    if (found === undefined) throw new Error(`no session was opened for ${key}`);
    return found;
  }

  // Runs one of the live session's tools as the model would. An `ask_owner`
  // call resolves when the owner answers, or with pending when it parks.
  async call(key: string, tool: string, input: Record<string, unknown>): Promise<unknown> {
    const session = this.live.get(key);
    if (session === undefined) throw new Error(`no live session for ${key}`);
    // Its own tools by bare name; a mounted toolset's by wire name (11 R1, `findHostedTool`).
    const definition = findHostedTool(session.params.sessionTools, session.params.toolsets, tool);
    if (definition === undefined) throw new Error(`the session has no tool ${tool}`);
    this.calls += 1;
    const ctx: SessionToolContext = {
      callId: `call-${String(this.calls)}`,
      correlationId: key,
      emitEvent: (event) => {
        void this.emit(key, event);
      },
      awaitOwnerAnswer: (callId, questionIds) =>
        new Promise<OwnerAnswer>((resolve) => {
          this.pending.set(`${key}|${callId}`, { callId, questionIds, resolve });
        }),

      // An act's card (11-rogo-toolsets, A2): the waiting status in the transcript, as a host's.
      beginWaiting: (item) => {
        void this.emit(key, {
          kind: 'session.status',
          actor: 'system',
          status: 'waiting_owner',
          waitingOn: [item],
        });
        return () => {
          void this.emit(key, { kind: 'session.status', actor: 'system', status: 'thinking' });
        };
      },
      ...(this.callCeilingMs !== undefined && { callCeilingMs: this.callCeilingMs }),
    };
    return await definition.handler(input, ctx);
  }

  private stop(key: string): void {
    this.live.delete(key);
    for (const [id, ask] of this.pending) {
      if (!id.startsWith(`${key}|`)) continue;
      this.pending.delete(id);
      ask.resolve({ pending: true, questionIds: ask.questionIds });
    }
  }
}

// Runs a headless intake in-process, as the worker's activity would; a spec
// awaits `settled()` for the runs it launched.
export class InlineHeadlessLauncher {
  private readonly runAsWorker = AsyncLocalStorage.bind(runHeadlessIntake);
  readonly launched: HeadlessIntakeInput[] = [];
  readonly results: HeadlessIntakeResult[] = [];
  private runs: Promise<unknown>[] = [];

  launch(input: HeadlessIntakeInput): Promise<void> {
    this.launched.push(input);
    this.runs.push(
      this.runAsWorker(input).then((result) => {
        this.results.push(result);
      }),
    );
    return Promise.resolve();
  }

  async settled(): Promise<void> {
    const runs = this.runs;
    this.runs = [];
    await Promise.all(runs);
  }
}

export interface IntakeHarness {
  service: IntakeService;
  store: FakeIntakeStore;
  checkouts: FakeIntakeCheckouts;
  sessions: RecordingSessionHost;
  launcher: InlineHeadlessLauncher;
}

export const HOSTED_BASE_PROMPT = 'You are the analyst (hosted).';
export const HEADLESS_BASE_PROMPT = 'You are the analyst (headless).';
// What the fake returns for a kind's block (`IntakePrompts.block`): its name, so a spec can find it.
export const blockPlaceholder = (name: string): string => `<block:${name}>`;

// `repositories`: each repository the specs' work items name, by id and
// name, given one commit. `workSignal`: what the store signals.
export function wireCrIntake(
  repositories: { id: string; name: string }[],
  workSignal: WorkSignal = new FakeWorkSignal(),
): IntakeHarness {
  const store = new FakeIntakeStore();
  registerIntakeStore(
    new SignallingIntakeStore(store, workSignal, () => {
      // A spec reads the signals from the fake.
    }),
  );
  const checkouts = new FakeIntakeCheckouts();
  for (const repository of repositories) checkouts.addRepository(repository.id, repository.name);
  registerIntakeCheckouts(checkouts);
  registerIntakePrompts({
    base: (mode) => Promise.resolve(mode === 'hosted' ? HOSTED_BASE_PROMPT : HEADLESS_BASE_PROMPT),
    block: (name) => Promise.resolve(blockPlaceholder(name)),
  });
  registerFeatureContract(crIntakeContract);
  registerFeatureHeadlessRuns(new AgentFeatureHeadlessRuns(pino({ level: 'silent' })));
  const sessions = new RecordingSessionHost();
  registerSessionHost(sessions);
  const launcher = new InlineHeadlessLauncher();
  registerHeadlessIntakeLauncher(launcher);
  const service = new IntakeService({
    production: false,
    logWarn: () => {
      // A spec reads what it needs from the fakes.
    },
  });
  registerIntakeService(service);
  sessions.onParked(CR_INTAKE_FEATURE, (key, why) => service.onParked(key, why));
  // Intake is a purpose of the base conversation (03, step 1); the base itself is wired beside
  // target chat's (integration/_setup.ts).
  registerConversationPurpose(
    buildIntakePurpose(
      service,
      () => sessions,
      (conv) => getSubjectCustomers().placeOf('intakeId', conv.id),
    ),
  );
  // As `wireApiPorts` registers it (12, A2): open, then the purpose's join rule.
  registerSessionJoinRule(
    CR_INTAKE_FEATURE,
    purposeJoinRule(CR_INTAKE_FEATURE, (id) => service.joinAllowed(id), 'the intake is not open'),
  );
  return { service, store, checkouts, sessions, launcher };
}

export function resetCrIntake(): void {
  resetIntakeService();
  resetIntakeStore();
  resetIntakeCheckouts();
  resetIntakePrompts();
  resetFeatureContracts();
  resetFeatureHeadlessRuns();
  resetSessionHost();
  resetHeadlessIntakeLauncher();
  resetSessionJoinRules();
}

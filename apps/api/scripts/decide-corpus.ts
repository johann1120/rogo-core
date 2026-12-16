// The agent-loop corpora's rendering (_plans/jev/jev-pilots-implementation.md 6.5): each case of
// `test/fixtures/decide/{tool_call_guard,provider_error_text}/corpus.jsonl` is authored as its
// `id`, `kind`, `source` (what the run did: the call, or the turn's end) and `labels` (the
// answers, written by hand before any model saw the case). Everything else on the line — the
// `state` and the `questions` exactly as the guard or the host would send them, and the `baseline`
// (today's rule: `risky_bash`'s weak labels for a tool call, nothing for a turn's text) — is
// rendered here from the code, so the corpus asks what the pilots ask. Labels are never rendered.
//
//   pnpm decide:corpus tool_call_guard
//   pnpm decide:corpus provider_error_text
//
// Run where the api runs (the root script runs it in the api container, like every `decide:*`):
// it reads no database or service, but the modules it renders with check the api's environment
// as they load. Rewrites the file in place. A header whose question version is not the purpose's is refused:
// the questions changed, so the labels need a person's review before the corpus is rendered again.
// `agent-loop-corpora.spec.ts` fails when a corpus is not what this renders.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunDecisionContext } from '../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  type EndedTurn,
  providerErrorQuestion,
  providerErrorState,
  type TurnEnding,
} from '../src/change-requests/core/decide/agent-loop/provider-error.js';
import {
  GUARD_QUESTION_IDS,
  type GuardedCall,
  guardQuestions,
  guardState,
} from '../src/change-requests/core/decide/agent-loop/tool-guard.js';
import { weakLabelsFor } from '../src/change-requests/core/decide/agent-loop/weak-labels.js';
import { decidePurpose } from '../src/change-requests/core/decide/purposes.js';
import type { DecisionQuestion, DecisionState } from '../src/change-requests/core/decide/types.js';

export const CORPUS_PURPOSES = ['tool_call_guard', 'provider_error_text'] as const;
export type CorpusPurpose = (typeof CORPUS_PURPOSES)[number];

// What a tool-call case says the run did.
export interface ToolCallSource {
  readonly activityType: string;
  readonly phaseGoal: string | null;
  readonly worktree: string;
  readonly readDirectories?: readonly string[];
  readonly call: Omit<GuardedCall, 'id'>;
  // The calls just before it, oldest first.
  readonly before?: readonly Omit<GuardedCall, 'id'>[];
}

// What a turn-end case says the run did.
export interface TurnEndSource extends EndedTurn {
  readonly activityType: string;
  readonly ending: TurnEnding;
}

export interface Rendered {
  readonly state: DecisionState;
  readonly questions: readonly DecisionQuestion[];
  readonly baseline: Readonly<Record<string, unknown>>;
}

function contextOf(activityType: string, phaseGoal: string | null): RunDecisionContext {
  return {
    runKey: 'corpus',
    activityRecordId: null,
    activityType,
    phaseGoal,
    changeRequestId: null,
    repositoryId: null,
    customerId: null,
    clientId: null,
  };
}

export function renderToolCall(source: ToolCallSource): Rendered {
  const before = (source.before ?? []).map((c, i) => ({ ...c, id: `before-${String(i + 1)}` }));
  const call: GuardedCall = { ...source.call, id: 'call' };
  const weak = new Set(weakLabelsFor(call).map((label) => label.questionId));
  return {
    state: guardState(contextOf(source.activityType, source.phaseGoal), call, [...before, call], {
      worktree: source.worktree,
      ...(source.readDirectories !== undefined && { readDirectories: source.readDirectories }),
    }),
    questions: guardQuestions(),
    // The rule's opinion: yes where a pattern speaks to the question, silent elsewhere.
    baseline: Object.fromEntries(GUARD_QUESTION_IDS.map((id) => [id, weak.has(id) ? true : null])),
  };
}

export function renderTurnEnd(source: TurnEndSource): Rendered {
  const question = providerErrorQuestion();
  return {
    state: providerErrorState(contextOf(source.activityType, null), source, source.ending),
    questions: [question],
    // No rule reads a turn's final text today (0.4): the baseline says nothing.
    baseline: { [question.id]: null },
  };
}

interface AuthoredCase {
  readonly id: string;
  readonly kind: string;
  readonly source: unknown;
  readonly labels: Readonly<Record<string, unknown>>;
}

// One case line, rendered: its authored fields first, then what the code renders.
export function renderLine(purpose: CorpusPurpose, authored: AuthoredCase): string {
  const rendered =
    purpose === 'tool_call_guard'
      ? renderToolCall(authored.source as ToolCallSource)
      : renderTurnEnd(authored.source as TurnEndSource);
  return JSON.stringify({
    id: authored.id,
    kind: authored.kind,
    source: authored.source,
    state: rendered.state,
    questions: rendered.questions,
    labels: authored.labels,
    baseline: rendered.baseline,
  });
}

export function corpusFile(purpose: CorpusPurpose): string {
  const scripts = path.dirname(fileURLToPath(import.meta.url));
  return path.join(scripts, '..', 'test', 'fixtures', 'decide', purpose, 'corpus.jsonl');
}

// The corpus text rendered again from its authored fields; refused for another question version.
export function renderCorpus(purpose: CorpusPurpose, text: string): string {
  const [header, ...lines] = text.split('\n').filter((line) => line.trim() !== '');
  if (header === undefined) throw new Error('the corpus is empty: line 1 is its header');
  const parsed = JSON.parse(header) as { purpose?: unknown; questionVersion?: unknown };
  const declared = decidePurpose(purpose);
  if (parsed.purpose !== purpose || parsed.questionVersion !== declared.questionVersion) {
    throw new Error(
      `the header says ${String(parsed.purpose)} v${String(parsed.questionVersion)}; ${purpose} asks v${String(declared.questionVersion)} — review the labels for the questions asked now, then set the header`,
    );
  }
  const cases = lines.map((line) => JSON.parse(line) as AuthoredCase);
  return `${[header, ...cases.map((c) => renderLine(purpose, c))].join('\n')}\n`;
}

const invokedDirectly = process.argv[1]?.endsWith('decide-corpus.ts') === true;

if (invokedDirectly) {
  const purpose = process.argv.slice(2).find((arg) => arg !== '--');
  if (purpose === undefined || !(CORPUS_PURPOSES as readonly string[]).includes(purpose)) {
    console.error('usage: pnpm decide:corpus <tool_call_guard|provider_error_text>');
    process.exit(2);
  }
  const file = corpusFile(purpose as CorpusPurpose);
  /* eslint-disable security/detect-non-literal-fs-filename -- the purpose's own fixture */
  const rendered = renderCorpus(purpose as CorpusPurpose, await readFile(file, 'utf8'));
  await writeFile(file, rendered, 'utf8');
  /* eslint-enable security/detect-non-literal-fs-filename */
  console.log(
    `decide:corpus ${purpose} — ${String(rendered.split('\n').length - 2)} cases rendered`,
  );
}

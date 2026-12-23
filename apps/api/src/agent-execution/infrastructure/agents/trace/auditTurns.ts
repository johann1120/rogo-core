// G5 — derive the tool-call/permission audit from a captured turn. Runs on the
// RAW turn (full paths/commands) so it can reason about what the agent touched,
// but every flag `detail` it emits is redaction-safe (basename / command head /
// scrubbed error snippet) so the flags are safe to persist under G7.

import path from 'node:path';
import { isInsideRoot } from '../../../../shared/core/domain/fs-paths.js';
import type {
  CapturedToolCall,
  CapturedTurn,
  ShellObservation,
} from '../../../core/domain/agent.js';
import type { AgentTurnFlag } from '../../../core/domain/agent-trace.js';
import { scrubSecretsInString } from '../../../core/domain/agent-trace-redaction.js';
import { RISKY_BASH_PATTERNS } from '../../../core/domain/risky-bash.js';
import {
  classifyShellCall,
  SHELL_CALL_CLASSES,
  type ShellCallClass,
  shellCallFlagOf,
  shellObservationOf,
} from '../../../core/domain/shell-calls.js';

export interface TurnAuditContext {
  // Absolute worktree root — writes/reads outside it are notable.
  worktreePath: string;
  // Absolute extra-readable dirs (RunParams.additionalDirectories).
  additionalDirectories: string[];
}

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'NotebookRead']);

// The patterns, named, live in core (`core/domain/risky-bash.ts`), where the tool-call guard's
// weak labels read the same list.
const RISKY_BASH: RegExp[] = RISKY_BASH_PATTERNS.map((p) => p.pattern);

const PATH_ARG_KEYS = ['path', 'file_path', 'filePath', 'notebook_path'] as const;

function pathArg(input: Record<string, unknown>): string | null {
  for (const k of PATH_ARG_KEYS) {
    // eslint-disable-next-line security/detect-object-injection -- k is a typed literal-union constant, never user input
    const v = input[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return null;
}

function toAbsolute(p: string | null, worktreePath: string): string | null {
  if (p === null) return null;
  return path.isAbsolute(p) ? p : path.join(worktreePath, p);
}

function auditToolCall(call: CapturedToolCall, ctx: TurnAuditContext): AgentTurnFlag[] {
  const flags: AgentTurnFlag[] = [];
  const abs = toAbsolute(pathArg(call.input), ctx.worktreePath);

  // A write lands in the worktree when it is below it; the worktree directory itself is no file.
  if (
    abs !== null &&
    WRITE_TOOLS.has(call.name) &&
    !isInsideRoot(ctx.worktreePath, abs, { rootCounts: false })
  ) {
    flags.push({ code: 'write_outside_step', detail: path.basename(abs) });
  }
  if (
    abs !== null &&
    READ_TOOLS.has(call.name) &&
    !isInsideRoot(ctx.worktreePath, abs, { rootCounts: false }) &&
    ctx.additionalDirectories.some((d) => isInsideRoot(d, abs, { rootCounts: true }))
  ) {
    flags.push({ code: 'read_additional_dir', detail: path.basename(abs) });
  }
  // Every harness's shell call, in one shape (`shellObservationOf`): Claude Code's `Bash`, and a
  // call an ACP adapter stamped as one (Codex's `exec_command`).
  const cmd = shellObservationOf(call)?.command ?? '';
  if (cmd !== '' && RISKY_BASH.some((re) => re.test(cmd))) {
    flags.push({ code: 'risky_bash', detail: scrubSecretsInString(cmd.slice(0, 80)) });
  }
  if (call.isError === true || call.denied === true) {
    const summary = scrubSecretsInString((call.resultSummary ?? '').slice(0, 120));
    flags.push({
      code: deniedCall(call) ? 'permission_denied' : 'tool_error',
      detail: `${call.name}: ${summary}`,
    });
  }
  return flags;
}

const DENIED = /permission|not allowed|denied/i;

// A call that ran nothing: the run's permission policy denied it (`denied`), or its result says so.
function deniedCall(call: CapturedToolCall): boolean {
  return call.denied === true || (call.isError === true && DENIED.test(call.resultSummary ?? ''));
}

function shellSaid(call: CapturedToolCall): string | null {
  const shell = shellObservationOf(call);
  return shell === null ? null : `shell: ${shell.command ?? shell.paths.join(' ')}`;
}

// What a look-only run executed with this call, or null: a shell command, or a script the model
// wrote (or a tool it called from inside one). A call that was denied ran nothing.
function lookOnlyExecution(call: CapturedToolCall): AgentTurnFlag | null {
  if (deniedCall(call)) return null;
  const said = call.script === undefined ? shellSaid(call) : `script: ${call.script}`;
  return said === null
    ? null
    : { code: 'look_only_execution', detail: scrubSecretsInString(said.slice(0, 80)) };
}

// A shell call's classes as flags (model-step-tools 12.1), each with the command's head — or the
// path it read, when the harness reported no command — scrubbed, as `risky_bash` carries it.
function shellFlags(
  observation: ShellObservation,
  classes: readonly ShellCallClass[],
): AgentTurnFlag[] {
  const said = observation.command ?? observation.paths.join(' ');
  const detail = scrubSecretsInString(said.slice(0, 80));
  return classes.map((cls) => ({ code: shellCallFlagOf(cls), detail }));
}

export function auditTurn(turn: CapturedTurn, ctx: TurnAuditContext): AgentTurnFlag[] {
  return auditTurns([turn], ctx)[0] ?? [];
}

interface ClassifiedShellCall {
  observation: ShellObservation;
  classes: Set<ShellCallClass>;
}

// Every shell call of the run by its tool call id: the classes of all its reports together, and the
// report that carried the command when one did.
function shellCallsOf(
  turns: readonly CapturedTurn[],
  worktreePath: string,
): Map<string, ClassifiedShellCall> {
  const shell = new Map<string, ClassifiedShellCall>();
  for (const call of turns.flatMap((turn) => turn.toolCalls)) {
    const observation = shellObservationOf(call);
    if (observation === null) continue;
    const classes = classifyShellCall(observation, worktreePath);
    const seen = shell.get(call.toolUseId);
    if (seen === undefined) {
      shell.set(call.toolUseId, { observation, classes: new Set(classes) });
      continue;
    }
    for (const cls of classes) seen.classes.add(cls);
    if (seen.observation.command === null) seen.observation = observation;
  }
  return shell;
}

/**
 * The flags of each of a run's turns, in order. A shell call is classified once per tool call id
 * across the run: a harness that reports one call twice (a repeated `tool_call`, a replayed
 * history) has its classes — the union of every report, so a later report that carries the command
 * counts — flagged on the turn that first reported it. A cancelled or refused call is classified
 * like any other: it is what the model tried to run; `permission_denied` / `tool_error` beside it
 * say it did not. On a turn of a look-only run, a call that executed something — a shell command
 * or a script — is flagged `look_only_execution`, once per tool call id.
 */
export function auditTurns(
  turns: readonly CapturedTurn[],
  ctx: TurnAuditContext,
): AgentTurnFlag[][] {
  const shell = shellCallsOf(turns, ctx.worktreePath);
  const flagged = new Set<string>();
  const executed = new Set<string>();
  return turns.map((turn) =>
    turn.toolCalls.flatMap((call) => {
      const flags = auditToolCall(call, ctx);
      const execution =
        turn.lookOnly === true && !executed.has(call.toolUseId) ? lookOnlyExecution(call) : null;
      if (execution !== null) {
        executed.add(call.toolUseId);
        flags.push(execution);
      }
      const seen = shell.get(call.toolUseId);
      if (seen === undefined || flagged.has(call.toolUseId)) return flags;
      flagged.add(call.toolUseId);
      // In the rule's own order, whichever report added a class.
      const classes = classifyOrder(seen.classes);
      return [...flags, ...shellFlags(seen.observation, classes)];
    }),
  );
}

function classifyOrder(classes: ReadonlySet<ShellCallClass>): ShellCallClass[] {
  return SHELL_CALL_CLASSES.filter((cls) => classes.has(cls));
}

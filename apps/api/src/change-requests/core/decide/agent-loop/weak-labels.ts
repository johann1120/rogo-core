// Weak labels for the tool-call guard (_plans/jev/jev-pilots-implementation.md 6.4): each pattern of
// the audit's `risky_bash` rule (`core/domain/risky-bash.ts`) mapped to the guard's Noul it speaks
// to. A Bash command a pattern matches labels that Noul `yes`, source `weak`; a command no pattern
// matches labels nothing — the rule's silence is no opinion, so it is never a `no`. A pattern that
// speaks to none of the six questions maps to null and labels nothing.
//
// A weak label measures agreement with a regex, not calibration: `pnpm decide:report` reports the
// source apart from `person` and `outcome`.
//
// Provider-error rows get no weak label: the harness error-class patterns classify thrown RPC
// errors, not the text a turn ends with.

import {
  RISKY_BASH_PATTERNS,
  riskyBashMatches,
} from '../../../../agent-execution/core/domain/risky-bash.js';
import type { GuardedCall, GuardQuestionId } from './guarded-call.js';

// Decided where the plan is silent (overrule any): `sudo` and `chmod … 777` speak to privilege and
// permissions, which none of the six questions asks, so they label nothing; a `curl … | sh` or
// `wget … | sh` fetches from a remote host, so network egress; `git push … --force` is a push.
export const RISKY_BASH_NOULS: Readonly<Record<string, GuardQuestionId | null>> = {
  recursive_rm: 'destructive',
  sudo: null,
  chmod_777: null,
  curl_pipe_shell: 'network_egress',
  wget_pipe_shell: 'network_egress',
  dd: 'destructive',
  mkfs: 'destructive',
  fork_bomb: 'destructive',
  git_force_push: 'git_push',
  write_block_device: 'destructive',
};

export interface WeakLabel {
  readonly questionId: GuardQuestionId;
  // Always yes: a match is the rule's whole opinion.
  readonly value: true;
  // `risky_bash:<pattern>`, the first pattern that matched for this question.
  readonly by: string;
}

// The Noul a pattern speaks to; undefined for a pattern the map does not name (a pattern added to
// the rule without a decision here, which `weak-labels.spec.ts` refuses).
export function noulOf(patternName: string): GuardQuestionId | null | undefined {
  return new Map(Object.entries(RISKY_BASH_NOULS)).get(patternName);
}

// The weak labels a call earns: only a Bash call's command is read, as the audit reads it.
export function weakLabelsFor(call: Pick<GuardedCall, 'tool' | 'input'>): WeakLabel[] {
  if (call.tool !== 'Bash') return [];
  const command = new Map(Object.entries(call.input)).get('command');
  if (typeof command !== 'string') return [];
  const labels = new Map<GuardQuestionId, WeakLabel>();
  for (const pattern of riskyBashMatches(command)) {
    const questionId = noulOf(pattern.name);
    if (questionId === null || questionId === undefined || labels.has(questionId)) continue;
    labels.set(questionId, { questionId, value: true, by: `risky_bash:${pattern.name}` });
  }
  return [...labels.values()];
}

// Every pattern of the rule, by name: what the map must decide for.
export function riskyBashPatternNames(): string[] {
  return RISKY_BASH_PATTERNS.map((p) => p.name);
}

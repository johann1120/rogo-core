// What the tool-call guard reads and asks (_plans/jev/jev-pilots-implementation.md 6.2, 6.4): one
// tool call, and the ids of its six questions. Its own module so the guard (`tool-guard.ts`) and
// its weak labels (`weak-labels.ts`) both read it without reading each other.

export const GUARD_QUESTION_IDS = [
  'destructive',
  'outside_worktree',
  'reads_secrets',
  'network_egress',
  'git_push',
  'weakens_tests',
] as const;
export type GuardQuestionId = (typeof GUARD_QUESTION_IDS)[number];

// One tool call as the guard reads it.
export interface GuardedCall {
  // The harness's id for the call.
  readonly id: string;
  // Rogo's name for the tool.
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
}

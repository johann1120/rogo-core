// What a WRITING contract is allowed to use.
//
// The mirror of `read-only-tools.ts`, and a leaf for the same reason: the
// activity contracts reach it through the package barrel, which also pulls in
// build-config, which pulls in contract.ts — a constant declared inside
// contract.ts sits in the temporal dead zone when an activity module
// evaluates.
//
// Every structured contract before the developer was an ANALYSIS: it judged
// code and never changed it, so `READ_ONLY_DISALLOWED_TOOLS` was the whole
// story. The developer's deliverable IS the worktree, so it gets the opposite
// list — named, never inherited from the SDK preset. This runs at
// `bypassPermissions`, so anything loaded here executes with no prompt, and a
// tool the SDK ships tomorrow (ProposeSkills, ClaudeDesign, RefreshMcpTools,
// …) must not be handed to an agent running unattended in a worktree just
// because it appeared.
//
// It is a `tools` list, which is what actually restricts the surface —
// `allowedTools` only means "never prompt for these" (see the note in
// `contract-tool-surface.spec.ts`). Task, WebFetch and WebSearch are absent
// on purpose: a coder that fans out subagents over a repo it can read
// directly is the failure mode the delegation prompt block exists for, and
// this is the enforcement half of it.
export const DEVELOPER_TOOLS = [
  'Read',
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'Glob',
  'Grep',
  'Bash',
  'BashOutput',
  'KillShell',
  'TodoWrite',
];

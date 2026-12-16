// The names a contract gives the built-in tools it allows and denies (model-step-tools 1.4): Rogo's
// vocabulary, spelled as Claude Code spells them because that is where they came from. Every
// harness translates them through its launch profile (`LaunchProfile.toolNames` maps its own names
// onto these; Claude Code speaks them natively), and names the ones it cannot hold
// (`LaunchProfile.untranslatedTools`, with why), so a contract's limit never silently means nothing
// on one harness. A hosted Rogo tool (`mcp__<server>__<tool>`) is outside this list: every harness
// serves it as it is.
export const ROGO_TOOL_VOCABULARY = [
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
  'Task',
  'WebFetch',
  'WebSearch',
] as const;

export type RogoToolName = (typeof ROGO_TOOL_VOCABULARY)[number];

export function isRogoToolName(name: string): name is RogoToolName {
  return (ROGO_TOOL_VOCABULARY as readonly string[]).includes(name);
}
